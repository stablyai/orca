import { randomUUID } from 'node:crypto'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import {
  history,
  readInbox,
  writeInbox,
  type InboxState,
  type Machine
} from './desktop-receipt-storage'

export const notSent = new Error('CLI request was not dispatched')

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref())

/** One way to reach a host; `env` is '' for this computer. */
export type ReceiptTarget = {
  id: string
  env: string
  current: () => boolean
  pairing?: string
  call: (retry?: Machine['retry'], reconcile?: boolean) => Promise<unknown>
}
type Receipt = Machine['rows'][number]

const warn = (error: unknown) => console.warn('[CLI receipts] refresh failed', error)

export class DesktopReceiptInbox {
  private state!: InboxState
  /** Settles with the last queued change; every change waits for the one before. */
  private tail: Promise<unknown>
  private targetByEnv = new Map<string, ReceiptTarget>()
  private requestSlots = new PrioritySemaphore(4)
  private machinesSendingRetry = new Set<string>()
  /** Present while a machine's refresh loop runs; true asks it for one more round. */
  private refreshWanted = new Map<string, boolean>()
  private unreadNotices = new Map<string, { id: string; row: Receipt }>()
  private noticeTimer?: NodeJS.Timeout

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
      const next = {
        ...this.state,
        machines: this.state.machines.map((machine) => ({ ...machine }))
      }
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

  private findMachine(id: string) {
    return this.state?.machines.find((machine) => machine.id === id)
  }

  private currentTarget(id: string) {
    return [...this.targetByEnv.values()].find((target) => target.id === id && target.current())
  }

  async connect(env: string, target?: ReceiptTarget, token?: string, removed = false) {
    const prior = this.targetByEnv.get(env)
    const same = prior?.current() && prior.id === target?.id && prior.pairing === target?.pairing
    if (!same && (target || prior)) {
      if (target) {
        this.targetByEnv.set(env, target)
      } else {
        this.targetByEnv.delete(env)
      }
      if ([prior, target].some((either) => either && this.findMachine(either.id)?.rows.length)) {
        this.changed()
      }
    }
    if (removed || (target && (!same || !this.findMachine(target.id)?.aliases.includes(env)))) {
      await this.commit((state) => {
        const previous = state.machines.find((machine) => machine.aliases.includes(env))
        if (previous?.id === target?.id) {
          return false
        }
        if (previous) {
          previous.aliases = previous.aliases.filter((alias) => alias !== env)
        }
        state.machines = state.machines.filter((machine) => machine.aliases.length)
        if (target) {
          const empty: Machine = { id: target.id, aliases: [], rows: [], seen: [] }
          const connected = state.machines.find((machine) => machine.id === target.id) ?? empty
          connected.aliases = [...connected.aliases, env]
          state.machines = [...state.machines.filter((machine) => machine !== connected), connected]
          if (connected.rows.length) {
            return true
          }
        }
        // A row-less machine's alias is rebuilt on every connect; its next snapshot persists it.
        return previous?.rows.length ? true : previous ? 'disk' : 'memory'
      })
      for (const [key, notice] of this.unreadNotices) {
        if (!this.findMachine(notice.id)) {
          this.unreadNotices.delete(key)
        }
      }
    }
    if (target) {
      const machine = this.findMachine(target.id)
      if ((!same && machine?.retry) || (token ? token !== machine?.token : !same)) {
        this.invalidate(env)
      }
    }
  }

  invalidate(env: string) {
    const id = this.targetByEnv.get(env)?.id
    if (id) {
      const refreshing = this.refreshWanted.has(id)
      this.refreshWanted.set(id, true)
      if (!refreshing) {
        void this.refreshWhileWanted(id).catch(warn)
      }
    }
  }

  private async refreshWhileWanted(id: string) {
    while (this.refreshWanted.get(id)) {
      await delay(300)
      this.refreshWanted.set(id, false)
      await this.refresh(id).catch(warn)
    }
    this.refreshWanted.delete(id)
  }

  private async request(target: ReceiptTarget, ...args: Parameters<ReceiptTarget['call']>) {
    const release = await this.requestSlots.acquire(0)
    const cooldown = delay(1000)
    try {
      if (!this.isLive(target)) {
        throw notSent
      }
      return await target.call(...args)
    } finally {
      void cooldown.then(release)
    }
  }

  private isLive(target: ReceiptTarget) {
    return this.active() && this.targetByEnv.get(target.env) === target && target.current()
  }

  private async refresh(id: string) {
    const target = this.currentTarget(id)
    if (!target || this.machinesSendingRetry.has(id)) {
      return
    }
    const retry = this.findMachine(id)?.retry
    let retryResult = retry ? await this.request(target, retry, true) : null
    if (retry && retryResult === null) {
      retryResult = await this.request(target, retry)
    }
    const { receipts, token } = history.parse(await this.request(target))
    const finished = receipts.filter((receipt) => ['failed', 'succeeded'].includes(receipt.outcome))
    const seen = finished.map((receipt) => receipt.requestId)
    const visible = receipts.filter((receipt) => !['manual', 'deferred'].includes(receipt.outcome))
    const rows = [...new Map(visible.map((receipt) => [receipt.agent, receipt])).values()]
    const unseen: Receipt[] = []
    const saved = await this.commit(
      (state) => {
        const machine = state.machines.find((candidate) => candidate.id === id)
        if (!machine || machine.retry !== retry || (!retry && machine.token === token)) {
          return false
        }
        if (retry) {
          const reply =
            receipts.find((receipt) => receipt.requestId === retry.requestId) ?? retryResult
          const outcome = reply && typeof reply === 'object' && 'outcome' in reply && reply.outcome
          if (outcome && outcome !== 'pending') {
            machine.retry = undefined
            machine.denied = seen.includes(retry.requestId) ? undefined : retry.retryOfRequestId
          }
        }
        const latestFinished = new Map(finished.map((receipt) => [receipt.agent, receipt]))
        for (const receipt of latestFinished.values()) {
          if (!state.muted && !machine.seen.includes(receipt.requestId)) {
            unseen.push(receipt)
          }
        }
        const shown = machine.rows.length || rows.length
        Object.assign(machine, { token, seen, rows })
        return shown ? true : 'disk'
      },
      () => this.isLive(target)
    )
    if (saved && unseen.length) {
      for (const row of unseen) {
        const key = JSON.stringify([id, row.agent])
        this.unreadNotices.delete(key)
        this.unreadNotices.set(key, { id, row })
        const oldest = this.unreadNotices.keys().next()
        if (this.unreadNotices.size > 128 && !oldest.done) {
          this.unreadNotices.delete(oldest.value)
        }
      }
      this.noticeTimer ??= setTimeout(() => {
        this.noticeTimer = undefined
        if (this.active()) {
          this.changed()
        }
      }, 750).unref()
    }
  }

  async retry(id: string, parent: string) {
    const target = this.currentTarget(id)
    if (!target) {
      return
    }
    const accepted = await this.commit(
      (state) => {
        const machine = state.machines.find((candidate) => candidate.id === id)
        const failed = machine?.rows.find((row) => row.requestId === parent)
        if (!machine || !failed || this.retryBlockedBy(machine, failed)) {
          return false
        }
        const { agent, targetVersion } = failed
        machine.retry = { agent, targetVersion, retryOfRequestId: parent, requestId: randomUUID() }
        return true
      },
      () => this.isLive(target)
    )
    if (accepted) {
      this.machinesSendingRetry.add(id)
      const retry = this.findMachine(id)?.retry
      try {
        await this.request(target, retry)
      } catch (error) {
        if (error === notSent) {
          await this.commit((state) => {
            const machine = state.machines.find((candidate) => candidate.id === id)
            if (machine && machine.retry === retry) {
              machine.retry = undefined
            }
          })
        }
        throw error
      } finally {
        this.machinesSendingRetry.delete(id)
        this.invalidate(this.currentTarget(id)?.env ?? target.env)
      }
    }
  }

  private retryBlockedBy(machine: Machine, row: Receipt) {
    if (machine.retry || row.pendingRetry) {
      return 'pending'
    }
    if (!this.currentTarget(machine.id)) {
      return 'offline'
    }
    const allowed = row.retryable && !row.retryUsed && row.outcome === 'failed'
    return machine.denied === row.requestId ? 'denied' : allowed ? null : 'unavailable'
  }

  async mute(muted: boolean) {
    await this.commit((state) => {
      state.muted = muted
    })
    if (muted) {
      this.unreadNotices.clear()
    }
  }

  async read() {
    await this.tail
    const display = (machine: Machine, row: Receipt) => {
      const key = JSON.stringify([machine.id, row.agent])
      const disabled = machine.rows.some((current) => current.requestId === row.requestId)
        ? this.retryBlockedBy(machine, row)
        : 'stale'
      return { ...row, key, id: machine.id, aliases: machine.aliases, disabled }
    }
    const rows = this.state.machines.flatMap((machine) =>
      machine.rows.map((row) => display(machine, row))
    )
    const announcements =
      this.noticeTimer || this.state.muted
        ? []
        : [...this.unreadNotices.values()].flatMap(({ id, row }) => {
            const machine = this.findMachine(id)
            return machine ? [display(machine, row)] : []
          })
    if (!this.noticeTimer) {
      this.unreadNotices.clear()
    }
    return { rows, announcements, muted: this.state.muted }
  }
}
