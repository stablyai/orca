import { randomUUID } from 'node:crypto'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import {
  history,
  readInbox,
  writeInbox,
  type InboxState,
  type Machine
} from './desktop-receipt-storage'
export const notSent = new Error('CLI request was not dispatched')
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
export type ReceiptTarget = {
  id: string
  env: string
  current: () => boolean
  pairing?: string
  call: (retry?: Machine['retry'], reconcile?: boolean) => Promise<unknown>
}
const warn = (error: unknown) => console.warn('[CLI receipts] refresh failed', error)

export class DesktopReceiptInbox {
  private state!: InboxState
  private tail: Promise<unknown>
  private targets = new Map<string, ReceiptTarget>()
  private slots = new PrioritySemaphore(4)
  private sending = new Set<string>()
  private work = new Map<string, boolean>()
  private batch = new Map<string, { id: string; row: Machine['rows'][number] }>()
  private timer?: NodeJS.Timeout
  constructor(
    private path: string,
    private changed: () => void,
    private active: () => boolean
  ) {
    this.tail = readInbox(path).then((state) => {
      this.state = state
    })
    void this.tail.catch(warn)
  }
  // 'memory' skips the write and 'disk' skips the renderer notice for changes no reader can see.
  private commit(
    edit: (state: typeof this.state) => boolean | void | 'memory' | 'disk',
    current = this.active
  ) {
    const write = this.tail.then(async () => {
      this.state ??= await readInbox(this.path)
      const next = { ...this.state, machines: this.state.machines.map((m) => ({ ...m })) }
      const change = current() && edit(next)
      if (change === false) {
        return false
      }
      if (change !== 'memory') {
        await writeInbox(this.path, next, () => this.active() && current())
      }
      this.state = next
      if (change !== 'memory' && change !== 'disk') {
        this.changed()
      }
      return true
    })
    this.tail = write.catch(warn)
    return write
  }
  private machine(id: string) {
    return this.state?.machines.find((m) => m.id === id)
  }
  private target(id: string) {
    return [...this.targets.values()].find((t) => t.id === id && t.current())
  }
  async connect(env: string, target?: ReceiptTarget, token?: string, removed = false) {
    const prior = this.targets.get(env)
    const same = prior?.current() && prior.id === target?.id && prior.pairing === target?.pairing
    if (!same && (target || prior)) {
      if (target) {
        this.targets.set(env, target)
      } else {
        this.targets.delete(env)
      }
      if ([prior, target].some((t) => t && this.machine(t.id)?.rows.length)) {
        this.changed()
      }
    }
    if (removed || (target && (!same || !this.machine(target.id)?.aliases.includes(env)))) {
      await this.commit((s) => {
        const previous = s.machines.find((m) => m.aliases.includes(env))
        if (previous?.id === target?.id) {
          return false
        }
        if (previous) {
          previous.aliases = previous.aliases.filter((a) => a !== env)
        }
        s.machines = s.machines.filter((m) => m.aliases.length)
        if (target) {
          const empty: Machine = { id: target.id, aliases: [], rows: [], seen: [] }
          const m = s.machines.find((m) => m.id === target.id) ?? empty
          m.aliases = [...m.aliases, env]
          s.machines = [...s.machines.filter((x) => x !== m), m]
          if (m.rows.length) {
            return true
          }
        }
        // A row-less machine's alias is rebuilt on every connect; its next snapshot persists it.
        return previous?.rows.length ? true : previous ? 'disk' : 'memory'
      })
      for (const [key, notice] of this.batch) {
        if (!this.machine(notice.id)) {
          this.batch.delete(key)
        }
      }
    }
    if (target) {
      const m = this.machine(target.id)
      if ((!same && m?.retry) || (token ? token !== m?.token : !same)) {
        this.invalidate(env)
      }
    }
  }
  invalidate(env: string) {
    const id = this.targets.get(env)?.id
    if (id) {
      const busy = this.work.has(id)
      this.work.set(id, true)
      if (!busy) {
        void this.drain(id).catch(warn)
      }
    }
  }
  private async drain(id: string) {
    while (this.work.get(id)) {
      await delay(300)
      this.work.set(id, false)
      await this.refresh(id).catch(warn)
    }
    this.work.delete(id)
  }
  private async request(t: ReceiptTarget, ...args: Parameters<ReceiptTarget['call']>) {
    const release = await this.slots.acquire(0)
    const cooldown = delay(1000)
    try {
      if (!this.live(t)) {
        throw notSent
      }
      return await t.call(...args)
    } finally {
      void cooldown.then(release)
    }
  }
  private live(t: ReceiptTarget) {
    return this.active() && this.targets.get(t.env) === t && t.current()
  }
  private async refresh(id: string) {
    const t = this.target(id)
    if (!t || this.sending.has(id)) {
      return
    }
    const retry = this.machine(id)?.retry
    let result = retry ? await this.request(t, retry, true) : null
    if (retry && result === null) {
      result = await this.request(t, retry)
    }
    const { receipts, token } = history.parse(await this.request(t))
    const terminal = receipts.filter((r) => ['failed', 'succeeded'].includes(r.outcome))
    const seen = terminal.map((r) => r.requestId)
    const visible = receipts.filter((r) => !['manual', 'deferred'].includes(r.outcome))
    const rows = [...new Map(visible.map((r) => [r.agent, r])).values()]
    const fresh: Machine['rows'] = []
    const saved = await this.commit(
      (s) => {
        const m = s.machines.find((x) => x.id === id)
        if (!m || m.retry !== retry || (!retry && m.token === token)) {
          return false
        }
        if (retry) {
          const reply = receipts.find((r) => r.requestId === retry.requestId) ?? result
          const outcome = reply && typeof reply === 'object' && 'outcome' in reply && reply.outcome
          if (outcome && outcome !== 'pending') {
            m.retry = undefined
            // A deferred retry was not attempted, so it never spends the parent's retry.
            if (outcome !== 'deferred') {
              m.denied = seen.includes(retry.requestId) ? undefined : retry.retryOfRequestId
            }
          }
        }
        for (const r of new Map(terminal.map((r) => [r.agent, r])).values()) {
          if (!s.muted && !m.seen.includes(r.requestId)) {
            fresh.push(r)
          }
        }
        const shown = m.rows.length || rows.length
        Object.assign(m, { token, seen, rows })
        return shown ? true : 'disk'
      },
      () => this.live(t)
    )
    if (saved && fresh.length) {
      for (const row of fresh) {
        const key = JSON.stringify([id, row.agent])
        this.batch.delete(key)
        this.batch.set(key, { id, row })
        const first = this.batch.keys().next()
        if (this.batch.size > 128 && !first.done) {
          this.batch.delete(first.value)
        }
      }
      this.timer ??= setTimeout(() => {
        this.timer = undefined
        if (this.active()) {
          this.changed()
        }
      }, 750).unref()
    }
  }
  async retry(id: string, parent: string) {
    const t = this.target(id)
    if (!t) {
      return
    }
    const accepted = await this.commit(
      (s) => {
        const m = s.machines.find((x) => x.id === id)
        const r = m?.rows.find((x) => x.requestId === parent)
        if (!m || !r || this.disabled(m, r)) {
          return false
        }
        const { agent, targetVersion } = r
        m.retry = { agent, targetVersion, retryOfRequestId: parent, requestId: randomUUID() }
        return true
      },
      () => this.live(t)
    )
    if (accepted) {
      this.sending.add(id)
      const retry = this.machine(id)?.retry
      try {
        await this.request(t, retry)
      } catch (error) {
        if (error === notSent) {
          await this.commit((s) => {
            const m = s.machines.find((m) => m.id === id)
            if (m && m.retry === retry) {
              m.retry = undefined
            }
          })
        }
        throw error
      } finally {
        this.sending.delete(id)
        this.invalidate(this.target(id)?.env ?? t.env)
      }
    }
  }
  private disabled(m: Machine, r: Machine['rows'][number]) {
    if (m.retry || r.pendingRetry) {
      return 'pending'
    }
    if (!this.target(m.id)) {
      return 'offline'
    }
    const allowed = r.retryable && !r.retryUsed && r.outcome === 'failed'
    return m.denied === r.requestId ? 'denied' : allowed ? null : 'unavailable'
  }
  async mute(muted: boolean) {
    await this.commit((s) => {
      s.muted = muted
    })
    if (muted) {
      this.batch.clear()
    }
  }
  async read() {
    await this.tail
    const display = (m: Machine, r: Machine['rows'][number]) => {
      const key = JSON.stringify([m.id, r.agent])
      const disabled = m.rows.some((x) => x.requestId === r.requestId)
        ? this.disabled(m, r)
        : 'stale'
      return { ...r, key, id: m.id, aliases: m.aliases, disabled }
    }
    const rows = this.state.machines.flatMap((m) => m.rows.map((r) => display(m, r)))
    const announcements =
      this.timer || this.state.muted
        ? []
        : [...this.batch.values()].flatMap(({ id, row }) => {
            const m = this.machine(id)
            return m ? [display(m, row)] : []
          })
    if (!this.timer) {
      this.batch.clear()
    }
    return { rows, announcements, muted: this.state.muted }
  }
}
