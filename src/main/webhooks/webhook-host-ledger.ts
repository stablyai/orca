// What this host knows about its hooks and their calls, in an owner-only file, so a restart still
// starts and settles every call it took. Tagged with the account, as the turn outbox is.
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isMissingFileError } from '../runtime/rpc/server/pairing/device-registry-corruption'
import { NewerAgentHooks } from './webhook-host-newer-agent-hooks'
import {
  LedgerHook,
  mergeStoredNewerAgentHooks,
  StoredLedger,
  switchStoredLedgerAccount,
  type LedgerCall,
  type LedgerCallState,
  type LedgerIntent
} from './webhook-host-ledger-schemas'

export type { LedgerCall, LedgerCallState, LedgerHook, LedgerIntent }

const LEDGER_FILE = 'webhook-host.json'
// Kept as long as the cloud keeps call rows.
export const WEBHOOK_LEDGER_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

export class WebhookHostLedger {
  private stored: StoredLedger | null = null
  // The last write failed: memory holds what disk lacks, so the next save writes even if unchanged.
  private unsaved = false
  private readonly newerAgentHooks: NewerAgentHooks<LedgerHook>

  constructor(
    private readonly userDataPath: string,
    private readonly account: () => string | null,
    private readonly newerAgentBotIds: () => ReadonlySet<string>,
    private readonly accountEmail?: () => string | undefined
  ) {
    this.newerAgentHooks = new NewerAgentHooks(userDataPath, newerAgentBotIds, LedgerHook)
  }

  private get path(): string {
    return join(this.userDataPath, LEDGER_FILE)
  }

  /** The signed-in account's ledger; other accounts' ledgers stay preserved alongside it. */
  private ledger(): StoredLedger | null {
    const account = this.account()
    if (!account) {
      return null
    }
    if (this.stored?.account !== account) {
      const fromDisk = this.stored ? null : this.read()
      const misfiled =
        fromDisk !== null &&
        [fromDisk.hooks, ...Object.values(fromDisk.otherAccounts ?? {}).map((o) => o.hooks)]
          .flat()
          .some((hook) => this.newerAgentBotIds().has(hook.botId))
      const previous = this.stored
        ? this.stored
        : mergeStoredNewerAgentHooks(fromDisk, this.newerAgentHooks.readByAccount())
      const ledger = switchStoredLedgerAccount(previous, account, this.accountEmail?.())
      this.newerAgentHooks.noteLoaded(ledger, misfiled)
      this.stored = ledger
    } else if (!this.stored.email) {
      const email = this.accountEmail?.()
      if (email) {
        this.stored.email = email
      }
    }
    return this.stored
  }

  /** Records `owner.email` on the outgoing account's ledger before sign-out or switch. */
  backfillOwner(owner: { userId: string; email?: string }): void {
    if (!owner.email) {
      return
    }
    const ledger =
      this.stored?.account === owner.userId
        ? this.stored
        : mergeStoredNewerAgentHooks(this.read(), this.newerAgentHooks.readByAccount())
    if (ledger?.account === owner.userId && !ledger.email) {
      ledger.email = owner.email
      this.stored = ledger
      this.write()
    }
  }

  /** False when `hookId` belongs to another account's preserved ledger. */
  ownsHook(hookId: string): boolean {
    const ledger = this.ledger()
    if (!ledger || ledger.hooks.some((entry) => entry.hookId === hookId)) {
      return true
    }
    return !Object.values(ledger.otherAccounts ?? {}).some((other) =>
      other.hooks.some((entry) => entry.hookId === hookId)
    )
  }

  /** Hooks for `botId` preserved from other accounts, with their owner id and email. */
  otherAccountHooks(
    botId: string
  ): { hook: LedgerHook; ownerUserId: string; ownerEmail?: string }[] {
    const otherAccounts = this.ledger()?.otherAccounts
    if (!otherAccounts) {
      return []
    }
    return Object.entries(otherAccounts).flatMap(([ownerUserId, saved]) =>
      saved.hooks
        .filter((hook) => hook.botId === botId)
        .map((hook) => ({
          hook,
          ownerUserId,
          ...(saved.email ? { ownerEmail: saved.email } : {})
        }))
    )
  }

  /** Bots were written: a hook whose bot changed agents moves into the file older builds read, or out of it. */
  refile(): void {
    const ledger = this.ledger()
    if (ledger && this.newerAgentHooks.unfiled(ledger)) {
      this.write()
    }
  }

  private read(): StoredLedger | null {
    try {
      const parsed = StoredLedger.safeParse(JSON.parse(readFileSync(this.path, 'utf8')))
      return parsed.success ? parsed.data : null
    } catch (error) {
      if (!isMissingFileError(error)) {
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
    Object.assign(call, change, { updatedAt: now })
    if (change.state !== 'waiting_capacity') {
      delete call.retryAt
    }
    this.write()
    return call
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
