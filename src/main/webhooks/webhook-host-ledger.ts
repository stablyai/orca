// What this host knows about its hooks and their calls, in an owner-only file, so a restart still
// starts and settles every call it took. Tagged with the account, as the turn outbox is.
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { NewerAgentHooks } from './webhook-host-newer-agent-hooks'
import {
  LedgerHook,
  StoredLedger,
  WebhookCallEnd,
  type LedgerCall,
  type LedgerCallState,
  type LedgerIntent,
  type MovedWebhooks
} from './webhook-host-ledger-schemas'
import { isFileMissing } from '#shared/errors/errno-code'

export type { LedgerCall, LedgerCallState, LedgerHook }

const LEDGER_FILE = 'webhook-host.json'
// Kept as long as the cloud keeps call rows.
export const WEBHOOK_LEDGER_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

const emptyLedger = (account: string): StoredLedger => ({
  account,
  hooks: [],
  calls: [],
  intents: []
})

export class WebhookHostLedger {
  /** A call just ended without a run. */
  onOver: ((call: LedgerCall) => void) | null = null
  private stored: StoredLedger | null = null
  // The last write failed: memory holds what disk lacks, so the next save writes even if unchanged.
  private unsaved = false
  private unreadable = false
  // The disk failed, not the content: the next use reads again, and nothing is saved until that works.
  private unread = false
  private readonly newerAgentHooks: NewerAgentHooks<LedgerHook>

  constructor(
    private readonly userDataPath: string,
    private readonly account: () => string | null,
    newerAgentBotIds: () => ReadonlySet<string>,
    /** Bots on their way here, or gone from here: what is kept of them, nothing acts on. */
    private readonly comingBotIds: () => ReadonlySet<string> = () => new Set()
  ) {
    this.newerAgentHooks = new NewerAgentHooks(userDataPath, newerAgentBotIds, LedgerHook)
  }

  private get path(): string {
    return join(this.userDataPath, LEDGER_FILE)
  }

  /** The signed-in account's ledger; another account's is dropped, since its cloud owns those calls. */
  private ledger(): StoredLedger | null {
    const account = this.account()
    if (!account) {
      this.unread = false
      return null
    }
    if (this.stored?.account !== account) {
      try {
        const loaded = this.read()
        const ledger = loaded?.account === account ? loaded : emptyLedger(account)
        ledger.hooks = this.newerAgentHooks.load(account, ledger.hooks)
        this.stored = ledger
        this.unread = false
      } catch (error) {
        if (!this.unread) {
          console.warn('[webhooks] could not read the host ledger; trying again later', error)
        }
        this.unread = true
        return null
      }
    }
    return this.stored
  }

  /** Bots were written: a hook whose bot changed agents moves into the file older builds read, or out of it. */
  refile(): void {
    const ledger = this.ledger()
    if (ledger && this.newerAgentHooks.unfiled(ledger.hooks)) {
      this.write()
    }
  }

  /** What the file holds is unknown for now. */
  isUnread(): boolean {
    return this.ledger() === null && this.unread
  }

  /** Signed in, and what the file had was read. */
  isWhole(): boolean {
    return this.ledger() !== null && !this.unreadable && !this.newerAgentHooks.unreadable
  }

  private read(): StoredLedger | null {
    this.unreadable = false
    try {
      const parsed = StoredLedger.safeParse(JSON.parse(readFileSync(this.path, 'utf8')))
      this.unreadable = !parsed.success
      return parsed.success ? parsed.data : null
    } catch (error) {
      if (!isFileMissing(error)) {
        if (!(error instanceof SyntaxError)) {
          throw error
        }
        this.unreadable = true
        console.warn('[webhooks] the host ledger was unreadable; starting a new one')
      }
      return null
    }
  }

  /** Other writes may trail a crash and are reconciled. */
  private write(): void {
    if (!this.stored) {
      return
    }
    try {
      this.newerAgentHooks.save(this.path, this.stored, false)
      this.unsaved = false
    } catch (error) {
      this.unsaved = true
      console.warn('[webhooks] could not write the host ledger', error)
    }
  }

  /** On disk before it is in memory, so a failed write leaves nothing a redelivery or replay could trust. */
  private commit(change: (ledger: StoredLedger) => void): boolean {
    const ledger = this.ledger()
    if (!ledger) {
      if (this.unread) {
        throw new Error('webhooks_unreadable')
      }
      return false
    }
    const next = structuredClone(ledger)
    change(next)
    this.newerAgentHooks.save(this.path, next, true)
    this.stored = next
    return true
  }

  /** Drops the matching calls and deletes their files; one that won't go is left to the folder sweep. */
  private dropCalls(ledger: StoredLedger, drop: (call: LedgerCall) => boolean): void {
    const dropped = ledger.calls.filter(drop)
    if (dropped.length === 0) {
      return
    }
    ledger.calls = ledger.calls.filter((call) => !drop(call))
    for (const call of dropped) {
      if (call.file) {
        remove(call.file)
      }
    }
    this.write()
  }

  /** Every file a call row still owns. */
  files(): ReadonlySet<string> {
    return new Set(this.ledger()?.calls.flatMap((call) => (call.file ? [call.file] : [])) ?? [])
  }

  hooks(): readonly LedgerHook[] {
    const coming = this.comingBotIds()
    return (this.ledger()?.hooks ?? []).filter(({ botId }) => !coming.has(botId))
  }

  hook(hookId: string): LedgerHook | undefined {
    return this.hooks().find((entry) => entry.hookId === hookId)
  }

  /** Records the cloud's view of a hook; its generation only moves forward. */
  saveHook(hook: Omit<LedgerHook, 'called'>): void {
    const ledger = this.ledger()
    if (!ledger) {
      return
    }
    const known = ledger.hooks.find((entry) => entry.hookId === hook.hookId)
    const next: LedgerHook = {
      ...known,
      ...hook,
      epoch: Math.max(known?.epoch ?? 0, hook.epoch)
    }
    // Card reads say the same thing every time; only news is written.
    if (
      known &&
      !this.unsaved &&
      known.automationId === next.automationId &&
      known.botId === next.botId &&
      known.epoch === next.epoch &&
      known.state === next.state
    ) {
      return
    }
    ledger.hooks = [...ledger.hooks.filter((entry) => entry.hookId !== hook.hookId), next]
    this.write()
  }

  /** Keeps the hooks of a bot on its way here, with their calls, in place of an earlier copy. Written again by
   *  the same move, a call that came here meanwhile stays, and how far each is here. */
  putMoved({ hooks, calls }: MovedWebhooks, moveId: string): void {
    if (!this.isWhole()) {
      throw new Error('webhooks_unreadable')
    }
    const ids = new Set(hooks.map(({ hookId }) => hookId))
    this.commit((ledger) => {
      const again = new Set(
        ledger.hooks.flatMap((hook) => (hook.moveId === moveId ? [hook.hookId] : []))
      )
      const kept = ledger.calls.filter(({ hookId }) => !ids.has(hookId) || again.has(hookId))
      const here = new Set(kept.map(({ callId }) => callId))
      ledger.hooks = [
        ...ledger.hooks.filter(({ hookId }) => !ids.has(hookId) || again.has(hookId)),
        ...hooks.flatMap((hook) => (again.has(hook.hookId) ? [] : [{ ...hook, moveId }]))
      ]
      ledger.calls = [...kept, ...calls.filter(({ callId }) => !here.has(callId))]
    })
  }

  /** Forgets a hook, its calls and their files, and any create that minted it. */
  dropHook(hookId: string): void {
    const ledger = this.ledger()
    if (!ledger) {
      return
    }
    ledger.hooks = ledger.hooks.filter((entry) => entry.hookId !== hookId)
    ledger.intents = ledger.intents.filter((intent) => intent.hookId !== hookId)
    this.write()
    this.dropCalls(ledger, (call) => call.hookId === hookId)
  }

  /** Records a pause, resume or delete to send, or clears it once the cloud confirms. */
  setChange(hookId: string, change: LedgerHook['change']): void {
    this.commit((ledger) => {
      const hook = ledger.hooks.find((entry) => entry.hookId === hookId)
      if (hook) {
        hook.change = change
      }
    })
  }

  calls(): readonly LedgerCall[] {
    const { calls, hooks } = this.ledger() ?? { calls: [], hooks: [] }
    const coming = this.comingBotIds()
    const waiting = new Set(hooks.flatMap((hook) => (coming.has(hook.botId) ? hook.hookId : [])))
    return waiting.size ? calls.filter(({ hookId }) => !waiting.has(hookId)) : calls
  }

  call(callId: string): LedgerCall | undefined {
    return this.calls().find((entry) => entry.callId === callId)
  }

  /** Takes a delivered call, durably; false when signed out, so it isn't acknowledged. */
  receive(call: Omit<LedgerCall, 'state' | 'updatedAt'>, now: number): boolean {
    return this.commit((ledger) => {
      ledger.calls.push({ ...call, state: 'received', updatedAt: now })
      for (const hook of ledger.hooks.filter((entry) => entry.hookId === call.hookId)) {
        hook.epoch = Math.max(hook.epoch, call.epoch)
        if (!call.sample) {
          hook.called = true
        }
      }
    })
  }

  /** Moves a call on. */
  update(
    callId: string,
    change: Pick<LedgerCall, 'state'> & Partial<Pick<LedgerCall, 'runId' | 'reason' | 'retryAt'>>,
    now: number
  ): LedgerCall | undefined {
    const call = this.ledger()?.calls.find((entry) => entry.callId === callId)
    if (!call) {
      return undefined
    }
    // Once a run started or took the call in, the cloud needs no word of how that run ends.
    const waited = call.state === 'received' || call.state === 'waiting_capacity'
    const end = waited ? WebhookCallEnd.safeParse(change.state).data : undefined
    Object.assign(call, change, { updatedAt: now, ...(end ? { over: end } : {}) })
    if (change.state !== 'waiting_capacity') {
      delete call.retryAt
    }
    this.write()
    if (end) {
      this.onOver?.(call)
    }
    return call
  }

  /** The cloud knows the call is over. The next write saves it; a restart before one only says it again. */
  told(callId: string): void {
    delete this.call(callId)?.over
  }

  /**
   * Durable: the run id before the start is asked, so a replay asks for and makes that same run; the
   * call's file, so it goes with the row; a routed call's destination, so it is chosen once.
   */
  bind(
    callId: string,
    binding:
      | Pick<LedgerCall, 'reservedRunId'>
      | Pick<LedgerCall, 'file'>
      | Required<Pick<LedgerCall, 'automationId' | 'triggerId' | 'routed'>>
  ): void {
    this.commit((ledger) => {
      Object.assign(ledger.calls.find((entry) => entry.callId === callId) ?? {}, binding)
    })
  }

  /** Durable before the run launches, so recovery finds the run by this, not by run history. */
  bindRun(callId: string, runId: string, now: number): void {
    this.commit((ledger) => {
      const call = ledger.calls.find((entry) => entry.callId === callId)
      if (call && call.runId !== runId) {
        Object.assign(call, { state: 'started', runId, updatedAt: now })
      }
    })
  }

  /** Drops settled calls past retention, with their files, and retries failed deletes. */
  prune(now: number, isSettled: (call: LedgerCall) => boolean): void {
    const ledger = this.ledger()
    if (!ledger) {
      return
    }
    this.dropCalls(
      ledger,
      (call) => now - call.occurredAt > WEBHOOK_LEDGER_RETENTION_MS && isSettled(call)
    )
  }

  intents(): readonly LedgerIntent[] {
    return this.ledger()?.intents ?? []
  }

  saveIntent(intent: LedgerIntent): void {
    this.commit((ledger) => {
      ledger.intents = [
        ...ledger.intents.filter((entry) => entry.operationId !== intent.operationId),
        intent
      ]
    })
  }

  dropIntent(operationId: string): void {
    const ledger = this.ledger()
    if (ledger) {
      ledger.intents = ledger.intents.filter((entry) => entry.operationId !== operationId)
      this.write()
    }
  }

  /** A call the cloud cancelled, with its file; it won't be delivered again. */
  forget(callId: string): void {
    const ledger = this.ledger()
    if (ledger) {
      this.dropCalls(ledger, (call) => call.callId === callId)
    }
  }
}

function remove(file: string): void {
  try {
    rmSync(file, { force: true })
  } catch (error) {
    console.warn('[webhooks] could not delete a call file', error)
  }
}
