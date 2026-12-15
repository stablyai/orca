// Which saved account an `agy acp` on this host launched on. Saved accounts swap agy's one login
// inside one home, so the home can't tell; the selected saved account names it. A chat that
// launched on another account moves to the selected one at its next send.

import { getOptionalEmailAccountInlineLabel } from '../../shared/agent-accounts/managed-account-display-names'

type SelectionChangedListener = (
  committed: () => boolean,
  details?: { automatic?: boolean }
) => void
type Vault = {
  selectedAccountId: string | null
  accounts: readonly {
    id: string
    email: string | null
    displayName?: string
    updatedAt?: number
  }[]
}
type Process = { onExit(listener: () => void): void }
/** Where a launch's preparation left agy's login: on `key`, prepared for `target`; `failure` says
 *  why they differ. */
export type AgyPreparedLogin = { key: string; target: string; failure?: string }
export type AgyChatNotMoved = { sessionId: string; to: string; reason: string }

/** No saved account selected: agy runs on whatever login it holds. */
const NONE = ''

export class AgyAccountSelection {
  /** Undefined until the host's vault was first read. */
  private selected: string | null | undefined
  private revision = 0
  private emails = new Map<string, string>()
  private labels = new Map<string, string>()
  private updatedAts = new Map<string, number>()
  private savedIds = new Set<string>()
  private readonly removedIds = new Set<string>()
  private readVault: (() => Promise<unknown>) | null = null
  private readingVault: Promise<void> | null = null
  private readonly listeners = new Set<SelectionChangedListener>()
  private readonly processes = new Map<Process, string>()
  private readonly processCounts = new Map<string, number>()
  private readonly oldLoginsGone = new Set<() => void>()
  private readonly notMoved = new Set<(chat: AgyChatNotMoved) => void>()
  // The selection the latest preparation failed to put agy's login on, until one reaches it or
  // another is selected: relaunching a chat for it would only fail again.
  private stuck: string | null = null
  // A selection whose native drift repair wrote the credential but failed readback before cleanup ran.
  private pendingRepair: { accountId: string; from: string | null } | null = null
  // Target account ID of an active guarded automatic selection commit.
  private automaticSelectionId: string | null = null

  /** Marks an in-flight guarded host selection commit so listeners know its origin is automatic. */
  async runAutomatic<T>(accountId: string, run: () => Promise<T>): Promise<T> {
    this.automaticSelectionId = accountId
    try {
      return await run()
    } finally {
      void (this.automaticSelectionId === accountId && (this.automaticSelectionId = null))
    }
  }

  /** How the selection is read before anything noted it. */
  readWith = (read: () => Promise<unknown>): void => void (this.readVault = read)

  /** The vault as the host's account service last read or wrote it. */
  note(vault: Vault): void {
    const nextSavedIds = new Set(vault.accounts.map((account) => account.id))
    for (const previousId of this.savedIds) {
      if (!nextSavedIds.has(previousId) && this.hasTrackedProcess(previousId)) {
        this.removedIds.add(previousId)
      }
    }
    for (const keptId of nextSavedIds) {
      this.removedIds.delete(keptId)
    }
    this.savedIds = nextSavedIds
    this.pruneRemovedIds()
    if (nextSavedIds.size === 0 && vault.selectedAccountId === null && this.processes.size === 0) {
      this.pendingRepair = null
    }
    this.emails = new Map(
      vault.accounts.flatMap((account) => (account.email ? [[account.id, account.email]] : []))
    )
    this.labels = new Map(
      vault.accounts.flatMap((account) => {
        const label = getOptionalEmailAccountInlineLabel(account, '')
        return label ? [[account.id, label]] : []
      })
    )
    this.updatedAts = new Map(
      vault.accounts.flatMap((account) =>
        typeof account.updatedAt === 'number' && Number.isFinite(account.updatedAt)
          ? [[account.id, account.updatedAt]]
          : []
      )
    )
    const before = this.selected
    const automatic =
      vault.selectedAccountId !== null && this.automaticSelectionId === vault.selectedAccountId
    this.selected = vault.selectedAccountId
    if (before !== undefined && before !== vault.selectedAccountId) {
      this.stuck = this.pendingRepair = null
      this.revision += 1
      this.notify(automatic ? { automatic: true } : undefined)
    }
  }

  /** Saved credential timestamp for `accountId`, when noted from the vault. */
  updatedAt = (accountId: string): number | undefined => this.updatedAts.get(accountId)

  /** Monotonic counter bumped on every host selection or login change. */
  selectionRevision = (): number => this.revision

  /** Marks an account ID as removed while any live tracked invocation still references it. */
  noteRemoved(accountId: string): void {
    this.savedIds.delete(accountId)
    if (this.hasTrackedProcess(accountId)) {
      this.removedIds.add(accountId)
    }
  }

  /** Whether a running terminal on `account` matches a switch leaving `from` (including removed
   *  accounts when leaving an unsaved/removed login `''`). */
  matchesMoveFrom(account: string, from: string): boolean {
    return account === from || (from === NONE && this.removedIds.has(account))
  }

  /** Records a native drift repair whose post-write readback failed so the next verified select still cleans up. */
  notePendingRepair(accountId: string, from: string | null): void {
    this.pendingRepair = { accountId, from }
  }

  /** Whether `accountId` has a pending drift repair whose post-write readback failed. */
  hasPendingRepair(accountId: string): boolean {
    return this.pendingRepair?.accountId === accountId
  }

  /** Records that agy's login verifiably holds `accountId`; notifies listeners once when unblocking
   *  `stuck`, completing a pending repair, or finishing an explicit drift repair. */
  noteVerifiedLogin(
    accountId: string,
    options?: { repaired?: boolean }
  ): { repaired: boolean; pendingFrom?: string | null } {
    const wasStuck = this.stuck !== null && accountId === this.stuck
    if (wasStuck) {
      this.stuck = null
    }
    const pending = this.pendingRepair?.accountId === accountId ? this.pendingRepair : null
    if (pending) {
      this.pendingRepair = null
    }
    const repaired = Boolean(pending) || options?.repaired === true
    if (wasStuck || repaired) {
      this.revision += 1
      this.notify()
    }
    return pending ? { repaired, pendingFrom: pending.from } : { repaired }
  }

  /** What a start records: the account it launches on. */
  readonly atLaunch = async (): Promise<string> => {
    if (this.selected === undefined && this.readVault) {
      this.readingVault ??= this.readVault()
        .catch(() => undefined)
        .then(() => {
          this.readingVault = null
        })
      await this.readingVault
    }
    return this.selected ?? NONE
  }

  /** What a running child should match; null until the selection is known. */
  readonly current = (): string | null =>
    this.selected === undefined ? null : (this.selected ?? NONE)

  /** What a running child should match: the selection, or null while moving to it is known to
   *  fail. In memory only, so a send's check does no IO. */
  readonly target = (): string | null => {
    const current = this.current()
    return current !== null && current === this.stuck ? null : current
  }

  /** A failed preparation stops chats moving to its selection; the next evidence that agy's login
   *  holds it (a launch, listing, exit-time restore or the switch itself) lets them move again,
   *  each at its next send. */
  prepared(login: AgyPreparedLogin): void {
    if (login.failure !== undefined) {
      this.stuck = login.target
    } else if (this.stuck !== null && login.key === this.stuck) {
      this.stuck = null
      this.revision += 1
      this.notify()
    }
  }

  /** The saved account's email, when it has one. */
  email(key: string): string | null {
    return this.emails.get(key) ?? null
  }

  /** The saved account's custom display name, falling back to its email. */
  label(key: string): string | null {
    return this.labels.get(key) ?? null
  }

  /** Saved emails indexed by account id for the given keys. */
  emailsFor(keys: Iterable<string>): Record<string, string> {
    const out: Record<string, string> = {}
    for (const key of keys) {
      const email = key === NONE ? null : this.email(key)
      if (email) {
        out[key] = email
      }
    }
    return out
  }

  /** Saved display labels (alias or email) indexed by account id for the given keys. */
  labelsFor(keys: Iterable<string>): Record<string, string> {
    const out: Record<string, string> = {}
    for (const key of keys) {
      const label = key === NONE ? null : this.label(key)
      if (label) {
        out[key] = label
      }
    }
    return out
  }

  /** Account id reported for a terminal during a switch leaving `from` (maps removed accounts to null on unsaved drift recovery). */
  terminalAccountIdForMove(account: string, from: string | null): string | null {
    return account === NONE || (from === null && this.removedIds.has(account)) ? null : account
  }

  /** Listeners hear each new selection with `committed`, false once a later one replaced it. */
  onChanged(listener: SelectionChangedListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Tracks a non-ACP agy process (such as a PTY terminal) running on `key`; call the returned
   *  disposer when it exits so `onOldLoginsGone` fires once the last old-account process ends. */
  track(key: string): () => void {
    const process: Process = { onExit: () => {} }
    this.setProcess(process, key)
    return () => {
      const recorded = this.deleteProcess(process)
      if (recorded === undefined) {
        return
      }
      this.releaseRemovedIfUnused(recorded)
      if (recorded !== this.current() && !this.otherAccountRunning()) {
        this.oldLoginsGone.forEach((listener) => listener())
      }
    }
  }

  /** An agy process Orca started now, on the selected account until `spawned` says otherwise. */
  readonly started = (process: Process): void => {
    this.setProcess(process, this.current() ?? NONE)
    process.onExit(() => {
      const key = this.deleteProcess(process)
      if (key !== undefined) {
        this.releaseRemovedIfUnused(key)
      }
      if (key !== undefined && key !== this.current() && !this.otherAccountRunning()) {
        this.oldLoginsGone.forEach((listener) => listener())
      }
    })
  }

  /** A chat's agy spawned on `key`; one whose preparation failed says so in that chat. */
  readonly spawned = (
    process: Process,
    chat: { sessionId: string; key?: string; prepared?: AgyPreparedLogin }
  ): void => {
    // One on a login no saved account names (another home or store, a key) writes none of theirs back.
    if (chat.key === undefined) {
      this.deleteProcess(process)
    } else if (this.processes.has(process)) {
      this.setProcess(process, chat.key)
    }
    const { prepared } = chat
    if (prepared?.failure !== undefined) {
      const notMoved = { sessionId: chat.sessionId, to: prepared.target, reason: prepared.failure }
      this.notMoved.forEach((listener) => listener(notMoved))
    }
  }

  /** Hears each chat that started on another account than the selected one it was prepared for. */
  onChatNotMoved(listener: (chat: AgyChatNotMoved) => void): () => void {
    this.notMoved.add(listener)
    return () => {
      this.notMoved.delete(listener)
    }
  }

  /** The last agy Orca started on an account other than the selected one exited: one that
   *  refreshed its token may have written its login back over the selected account's. */
  onOldLoginsGone(listener: () => void): () => void {
    this.oldLoginsGone.add(listener)
    return () => {
      this.oldLoginsGone.delete(listener)
    }
  }

  private setProcess(process: Process, key: string): void {
    const previous = this.processes.get(process)
    if (previous === key) {
      return
    }
    if (previous !== undefined) {
      this.decrementProcessCount(previous)
    }
    this.processes.set(process, key)
    this.processCounts.set(key, (this.processCounts.get(key) ?? 0) + 1)
  }

  private deleteProcess(process: Process): string | undefined {
    const previous = this.processes.get(process)
    if (previous === undefined) {
      return undefined
    }
    this.processes.delete(process)
    this.decrementProcessCount(previous)
    return previous
  }

  private decrementProcessCount(key: string): void {
    const next = (this.processCounts.get(key) ?? 0) - 1
    if (next > 0) {
      this.processCounts.set(key, next)
    } else {
      this.processCounts.delete(key)
    }
  }

  /** Whether any live Orca-started agy process is currently tracked for `key`. */
  hasTrackedProcess(key: string): boolean {
    return (this.processCounts.get(key) ?? 0) > 0
  }

  private releaseRemovedIfUnused(key: string): void {
    if (this.removedIds.has(key) && !this.hasTrackedProcess(key)) {
      this.removedIds.delete(key)
    }
  }

  private pruneRemovedIds(): void {
    if (this.removedIds.size === 0) {
      return
    }
    for (const id of this.removedIds) {
      if (!this.hasTrackedProcess(id)) {
        this.removedIds.delete(id)
      }
    }
  }

  private otherAccountRunning(): boolean {
    const current = this.current()
    return this.processCounts.size > (current !== null && this.processCounts.has(current) ? 1 : 0)
  }

  private notify(details?: { automatic?: boolean }): void {
    const revision = this.revision
    const committed = (): boolean => this.revision === revision
    for (const listener of this.listeners) {
      try {
        listener(committed, details)
      } catch (error) {
        console.warn('[antigravity] a listener for the selected account failed:', error)
      }
    }
  }
}

/** The host's own agy, which chats on agy's home and on Orca's homes share. */
export const AGY_HOST_SELECTION = new AgyAccountSelection()
