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
  type LedgerIntent
} from './webhook-host-ledger-schemas'
import { isFileMissing } from '../../shared/errors/errno-code'

export type { LedgerCall, LedgerCallState, LedgerHook }

const LEDGER_FILE = 'webhook-host.json'

/** The host ledger's account while local webhooks are on; its calls are this host's alone. */
export const LOCAL_WEBHOOKS_ACCOUNT = 'local-webhooks'
// Local webhooks keep their own ledger files, so a cloud account's ledger never overwrites calls only this host holds.
const LOCAL_LEDGER_DIR = 'local-webhooks'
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
  private readonly filings = new Map<string, NewerAgentHooks<LedgerHook>>()
  private savingTold: Promise<void> | null = null

  constructor(
    private readonly userDataPath: string,
    private readonly account: () => string | null,
    private readonly newerAgentBotIds: () => ReadonlySet<string>,
    // Hears each settled call: local webhooks then stop counting one folded or refused as waiting.
    private readonly onUpdate: (
      callId: string,
      change: Pick<LedgerCall, 'state' | 'runId'>
    ) => void = () => {}
  ) {}

  private dir(account: string): string {
    return account === LOCAL_WEBHOOKS_ACCOUNT
      ? join(this.userDataPath, LOCAL_LEDGER_DIR)
      : this.userDataPath
  }

  private path(account: string): string {
    return join(this.dir(account), LEDGER_FILE)
  }

  /** The newer-agent hooks file beside the account's ledger file. */
  private newerAgentHooks(account: string): NewerAgentHooks<LedgerHook> {
    const dir = this.dir(account)
    let filing = this.filings.get(dir)
    if (!filing) {
      filing = new NewerAgentHooks(dir, this.newerAgentBotIds, LedgerHook)
      this.filings.set(dir, filing)
    }
    return filing
  }

  /** The signed-in account's ledger; another account's is dropped, since its cloud owns those calls. */
  private ledger(): StoredLedger | null {
    const account = this.account()
    if (!account) {
      return null
    }
    if (this.stored?.account !== account) {
      const loaded = this.read(this.path(account))
      const ledger = loaded?.account === account ? loaded : emptyLedger(account)
      ledger.hooks = this.newerAgentHooks(account).load(account, ledger.hooks)
      this.stored = ledger
    }
    return this.stored
  }

  /** Bots were written: a hook whose bot changed agents moves into the file older builds read, or out of it. */
  refile(): void {
    const ledger = this.ledger()
    if (ledger && this.newerAgentHooks(ledger.account).unfiled(ledger.hooks)) {
      this.write()
    }
  }

  private read(path: string): StoredLedger | null {
    try {
      const parsed = StoredLedger.safeParse(JSON.parse(readFileSync(path, 'utf8')))
      return parsed.success ? parsed.data : null
    } catch (error) {
      if (!isFileMissing(error)) {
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
      const { account } = this.stored
      this.newerAgentHooks(account).save(this.path(account), this.stored, false)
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
      return false
    }
    const next = structuredClone(ledger)
    change(next)
    this.newerAgentHooks(next.account).save(this.path(next.account), next, true)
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

  /** Every file a call row still owns, also a row of the other mode's ledger, waiting for that mode. */
  files(): ReadonlySet<string> {
    const active = this.ledger()
    const own = active ? this.path(active.account) : null
    const others = [join(this.userDataPath, LEDGER_FILE), this.path(LOCAL_WEBHOOKS_ACCOUNT)]
      .filter((path) => path !== own)
      .map((path) => this.read(path))
    const calls = [active, ...others].flatMap((ledger) => ledger?.calls ?? [])
    return new Set(calls.flatMap((call) => (call.file ? [call.file] : [])))
  }

  hooks(): readonly LedgerHook[] {
    return this.ledger()?.hooks ?? []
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
    return this.ledger()?.calls ?? []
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
    this.onUpdate(callId, change)
    if (end) {
      this.onOver?.(call)
    }
    return call
  }

  /** The cloud knows the call is over. One write saves all that one answer confirms. */
  told(callId: string): void {
    const call = this.call(callId)
    if (!call?.over) {
      return
    }
    delete call.over
    this.savingTold ??= Promise.resolve().then(() => {
      this.savingTold = null
      this.write()
    })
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
