import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { AgentCliAutoRunParams } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())
const row = lazyZodSchema(() =>
  AgentCliAutoRunParams.extend({
    outcome: z.enum(['pending', 'failed', 'succeeded', 'deferred', 'manual', 'interrupted']),
    previousVersion: AgentCliAutoRunParams.shape.targetVersion.optional(),
    failure: z.enum(['verification', 'install']).optional(),
    retryable: z.boolean(),
    pendingRetry: z.boolean(),
    retryUsed: z.boolean()
  }).strip()
)
const history = lazyZodSchema(() =>
  z.object({ token: z.string().max(128), receipts: z.array(row).max(128) })
)
const record = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    aliases: z.array(z.string()),
    token: z.string().optional(),
    seen: z.array(z.string()).max(128),
    rows: z.array(row),
    retry: AgentCliAutoRunParams.optional(),
    denied: z.string().optional()
  })
)
type Machine = z.infer<typeof record>
const stateSchema = lazyZodSchema(() => z.object({ muted: z.boolean(), machines: z.array(record) }))
export type ReceiptTarget = {
  id: string
  env: string
  current: () => boolean
  pairing?: string
  call: (retry?: Machine['retry'], reconcile?: boolean) => Promise<unknown>
}
const warn = (error: unknown) => console.warn('[CLI receipts] refresh failed', error)

export class DesktopReceiptInbox {
  private state!: z.infer<typeof stateSchema>
  private tail: Promise<unknown>
  private targets = new Map<string, ReceiptTarget>()
  private slots = new PrioritySemaphore(4)
  private work = new Map<string, boolean>()
  private batch = new Set<string>()
  private timer?: NodeJS.Timeout
  constructor(
    private path: string,
    private changed: () => void,
    private active: () => boolean
  ) {
    this.tail = this.load()
    void this.tail.catch(warn)
  }
  private async load() {
    try {
      this.state = stateSchema.parse(JSON.parse(await readFile(this.path, 'utf8')))
    } catch (e) {
      if (!isDefinitiveAbsence(e)) {
        throw e
      }
      this.state = { muted: false, machines: [] }
    }
  }
  private commit(edit: (state: typeof this.state) => boolean | void, current = this.active) {
    const write = this.tail.then(async () => {
      const next = { ...this.state, machines: this.state.machines.map((m) => ({ ...m })) }
      if (!current() || edit(next) === false) {
        return false
      }
      const ok = await writeSecureFileAsync(this.path, JSON.stringify(next), {
        durable: true,
        shouldPublish: () => this.active() && current()
      })
      if (!ok) {
        throw new Error('Receipt state unavailable')
      }
      this.state = next
      this.changed()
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
      if (prior || (target && this.machine(target.id)?.rows.length)) {
        this.changed()
      }
    }
    if (removed || (target && (!same || !this.machine(target.id)))) {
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
        }
        return true
      })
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
        throw new Error('CLI host changed')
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
    if (!t) {
      return
    }
    const retry = this.machine(id)?.retry
    const result = retry ? await this.request(t, retry, true) : null
    const { receipts, token } = history.parse(await this.request(t))
    const seen = receipts
      .filter((r) => ['failed', 'succeeded'].includes(r.outcome))
      .map((r) => r.requestId)
    const visible = receipts.filter((r) => !['manual', 'deferred'].includes(r.outcome))
    const rows = [...new Map(visible.map((r) => [r.agent, r])).values()]
    const fresh: string[] = []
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
            m.denied = seen.includes(retry.requestId) ? undefined : retry.retryOfRequestId
          }
        }
        for (const r of rows) {
          if (!s.muted && seen.includes(r.requestId) && !m.seen.includes(r.requestId)) {
            fresh.push(JSON.stringify([id, r.requestId]))
          }
        }
        Object.assign(m, { token, seen, rows })
        return true
      },
      () => this.live(t)
    )
    if (saved && fresh.length) {
      fresh.forEach((key) => this.batch.add(key))
      this.timer ??= setTimeout(() => {
        this.timer = undefined
        if (this.active()) {
          this.changed()
        }
      }, 750)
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
      await this.request(t, this.machine(id)?.retry).finally(() => this.invalidate(t.env))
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
    const rows = this.state.machines.flatMap((m) =>
      m.rows.map((r) => {
        const key = JSON.stringify([m.id, r.agent])
        const announce =
          !this.timer && this.batch.has(JSON.stringify([m.id, r.requestId])) && !this.state.muted
        return { ...r, key, id: m.id, aliases: m.aliases, disabled: this.disabled(m, r), announce }
      })
    )
    if (!this.timer) {
      this.batch.clear()
    }
    return { rows, muted: this.state.muted }
  }
}
