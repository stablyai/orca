// Which saved account an `agy acp` on this host launched on. Saved accounts swap agy's one login
// inside one home, so the home can't tell; the selected saved account names it. A chat that
// launched on another account moves to the selected one at its next send.

import { release } from 'node:os'
import { isWslGuestProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { ORCAD_WSL_HOST_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { getOptionalEmailAccountInlineLabel } from '#shared/agent-accounts/managed-account-display-names'
import { recordAgyLoginWay } from '../../telemetry/agy-account-result'
import { AgyAccountProcessTracker, type TrackedAgyProcess } from './agy-account-process-tracker'
import { agyWasReady, noteReadyAgy, readAgyReadiness } from './agy-private-login-readiness'

type SelectionChangedListener = (committed: () => boolean) => void
type Vault = {
  selectedAccountId: string | null
  driftingAccountIds?: readonly string[]
  accounts: readonly {
    id: string
    email: string | null
    displayName?: string
    updatedAt?: number
    signedOutAt?: number
    profileOwnerMismatch?: boolean
  }[]
}
type Process = TrackedAgyProcess
/** Where a launch's preparation left agy's login: on `key`, prepared for `target`; `failure` says
 *  why they differ. */
export type AgyPreparedLogin = { key: string; target: string; failure?: string }
export type AgyChatNotMoved = { sessionId: string; to: string; reason: string }

/** No saved account selected: agy runs on whatever login it holds. */
const NONE = ''

const privateHost =
  process.platform === 'darwin' ||
  (process.platform === 'linux' &&
    process.env[ORCAD_WSL_HOST_ENV] !== '1' &&
    !/microsoft|wsl/i.test(release()) &&
    !isWslGuestProcess())
export const privateAntigravityAccountsEnabled = (): boolean => privateHost && agyWasReady()

/** The version of the agy this host's chats run, whenever one is read. */
export function noteAgyVersion(version: string | null): void {
  if (privateHost && version) {
    void noteReadyAgy(version)
    recordAgyLoginWay(privateAntigravityAccountsEnabled() ? 'private' : 'shared', version)
  }
}

let chatsRunOwnCommand = () => false

/** The agy on PATH, which counts only while chats run it too. */
export function noteStockAgyVersion(version: string | null): void {
  if (!chatsRunOwnCommand()) {
    noteAgyVersion(version)
  }
}

/** At start: settles this run's way, then reads agy once later for people who only use terminals. */
export function startAgyLoginWay(ownCommand: () => boolean): void {
  chatsRunOwnCommand = ownCommand
  if (!privateHost || readAgyReadiness()) {
    return
  }
  setTimeout(() => {
    if (ownCommand()) {
      return
    }
    void import('../../rate-limits/providers/antigravity/antigravity-usage-host-program')
      .then(({ prepareHostAntigravityRunner }) => prepareHostAntigravityRunner('agy', {}))
      .then((runner) => runner?.verifyVersion())
      .catch((error: unknown) => console.warn('[antigravity] could not read agy version:', error))
  }, 30_000).unref()
}

export class AgyAccountSelection {
  /** Undefined until the host's vault was first read. */
  private selected: string | null | undefined
  private signedOut = false
  private revision = 0

  savedLoginPresent(key: string): boolean | undefined {
    return key && key === this.selected ? !this.signedOut : undefined
  }

  private hostPicks = 0
  private chosenPick = 0

  beginPick() {
    return ++this.hostPicks
  }

  // A successful Add also chooses an account. Automatic switches never supersede a person's pick.
  commitPick(pick = this.beginPick()) {
    if (pick < this.chosenPick) {
      return false
    }
    this.chosenPick = pick
    return true
  }

  private choice = 0
  get choiceRevision() {
    return this.choice
  }
  private emails = new Map<string, string>()
  private labels = new Map<string, string>()
  private updatedAts = new Map<string, number>()
  private readonly tracked = new AgyAccountProcessTracker()
  private readVault: (() => Promise<unknown>) | null = null
  private readingVault: Promise<unknown> | null = null
  private readonly listeners = new Set<SelectionChangedListener>()
  private readonly oldLoginsGone = new Set<() => void>()
  private readonly driftingChanged = new Set<() => void>()
  private readonly notMoved = new Set<(chat: AgyChatNotMoved) => void>()
  // The selection the latest preparation failed to put agy's login on and the login left on disk,
  // until one reaches it or another is selected: relaunching a chat for it would only fail again.
  private stuck: { target: string; holder: string } | null = null
  // A selection whose native drift repair wrote the credential but failed readback before cleanup ran.
  private pendingRepair: { accountId: string; from: string | null } | null = null

  /** How the selection is read before anything noted it. */
  readWith(read: () => Promise<unknown>): void {
    this.readVault = read
  }

  /** The vault as the host's account service last read or wrote it. */
  note(vault: Vault): void {
    const before = this.selected
    const needsDriftSync = this.tracked.syncVault(
      vault.accounts.map((account) => account.id),
      before,
      vault.selectedAccountId,
      vault.driftingAccountIds
    )
    if (
      vault.accounts.length === 0 &&
      vault.selectedAccountId === null &&
      !this.tracked.hasProcesses()
    ) {
      this.stuck = null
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
    const nextSelected = vault.selectedAccountId ?? NONE
    const clearedPreReadStuck =
      before === undefined &&
      this.stuck !== null &&
      (this.stuck.target === NONE || this.stuck.target !== nextSelected)
    if (clearedPreReadStuck) {
      this.stuck = null
    }
    const row = vault.accounts.find((entry) => entry.id === vault.selectedAccountId)
    this.signedOut =
      !row || row.profileOwnerMismatch === true || (row.signedOutAt ?? -1) >= (row.updatedAt ?? 0)
    this.selected = vault.selectedAccountId ?? null
    if (needsDriftSync) {
      this.emitDriftingChanged()
    }
    if (before !== undefined && before !== vault.selectedAccountId) {
      this.choice++
      this.stuck = null
      this.pendingRepair = null
      this.revision += 1
      this.notify()
    } else if (
      before === undefined &&
      (clearedPreReadStuck || this.tracked.otherAccountRunning(this.current()))
    ) {
      this.revision += 1
      this.notify()
    }
  }

  /** Saved credential timestamp for `accountId`, when noted from the vault. */
  updatedAt(accountId: string): number | undefined {
    return this.updatedAts.get(accountId)
  }

  /** Monotonic counter bumped on every host selection or login change. */
  selectionRevision(): number {
    return this.revision
  }

  /** Marks an account ID as removed while any live tracked invocation still references it. */
  noteRemoved(accountId: string): void {
    if (this.tracked.noteRemoved(accountId)) {
      this.emitDriftingChanged()
    }
  }

  /** Whether a running terminal on `account` matches a switch leaving `from` (including removed
   *  accounts when leaving an unsaved/removed login `''`). */
  matchesMoveFrom(account: string, from: string): boolean {
    return this.tracked.matchesMoveFrom(account, from)
  }

  /** Records a native drift repair whose post-write readback failed so the next verified select still cleans up. */
  notePendingRepair(accountId: string, from: string | null): void {
    this.pendingRepair = { accountId, from }
  }

  /** Whether `accountId` has a pending drift repair whose post-write readback failed. */
  hasPendingRepair(accountId: string): boolean {
    return this.pendingRepair?.accountId === accountId
  }

  readonly driftGeneration = (): number => this.tracked.driftGeneration()
  readonly beginSwitch = (target: string | null) => this.tracked.beginSwitch(target)
  readonly mayHaveDrifted = (id: string): boolean => this.tracked.mayHaveDrifted(id, this.selected)
  readonly driftingAccountIdsFor = (
    sel: string | null,
    accs: readonly { id: string }[]
  ): string[] => this.tracked.driftingAccountIdsFor(this.selected, sel, accs)
  readonly noteObservedLogin = (
    id: string | null,
    at?: number | null,
    opts?: { sync?: boolean }
  ): void => {
    if (this.tracked.noteObservedLogin(id, this.selected, at) && opts?.sync !== false) {
      this.emitDriftingChanged()
    }
  }
  onDriftingChanged(listener: () => void): () => void {
    this.driftingChanged.add(listener)
    return () => this.driftingChanged.delete(listener)
  }

  /** Records that agy's login verifiably holds `accountId`; notifies listeners once when unblocking
   *  `stuck`, completing a pending repair, finishing an explicit drift repair, or reconciling off-account chats. */
  noteVerifiedLogin(
    accountId: string,
    options?: { repaired?: boolean; reconcileOffAccount?: boolean }
  ): { repaired: boolean; pendingFrom?: string | null } {
    const wasStuck = this.stuck !== null && accountId === this.stuck.target
    if (wasStuck) {
      this.stuck = null
    }
    const pending = this.pendingRepair?.accountId === accountId ? this.pendingRepair : null
    if (pending) {
      this.pendingRepair = null
    }
    const repaired = Boolean(pending) || options?.repaired === true
    if (wasStuck || repaired || options?.reconcileOffAccount === true) {
      this.revision += 1
      this.notify()
    }
    return pending ? { repaired, pendingFrom: pending.from } : { repaired }
  }

  /** What a start records: the account it launches on. */
  readonly atLaunch = async (): Promise<string> => {
    if (this.selected === undefined && this.readVault) {
      this.readingVault ??= this.readVault()
        .catch((error: unknown) => {
          if (privateAntigravityAccountsEnabled()) {
            throw error
          }
        })
        .finally(() => {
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
    return current !== null && current === this.stuck?.target ? null : current
  }

  /** On-disk login holding `target` when its latest preparation failed, else null. */
  readonly stuckHolder = (target: string): string | null =>
    this.stuck?.target === target ? this.stuck.holder : null

  /** A failed preparation stops chats moving to its selection; the next evidence that agy's login
   *  holds it (a launch, listing, exit-time restore or the switch itself) lets them move again,
   *  each at its next send. */
  prepared(login: AgyPreparedLogin): void {
    if (login.failure !== undefined) {
      this.stuck = { target: login.target, holder: login.key }
    } else if (this.stuck !== null && login.key === this.stuck.target) {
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
    return this.tracked.terminalAccountIdForMove(account, from)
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
  track(key: string, options?: { markDrifting?: boolean }): () => void {
    const process: Process = { onExit: () => {} }
    if (this.tracked.setProcess(process, key, this.selected, options)) {
      this.emitDriftingChanged()
    }
    return () => this.releaseProcess(process)
  }

  /** An agy process Orca started now, on the selected account until `spawned` says otherwise. */
  readonly started = (process: Process): void => {
    this.tracked.setProcess(process, this.current() ?? NONE, this.selected, { tentative: true })
    process.onExit(() => this.releaseProcess(process))
  }

  private releaseProcess(process: Process): void {
    const { previous: key, driftingAdded } = this.tracked.deleteProcess(process, this.selected)
    if (key === undefined) {
      return
    }
    const removed = this.tracked.releaseRemovedIfUnused(key)
    if (driftingAdded || removed) {
      this.emitDriftingChanged()
    }
    if (key !== this.current() && !this.tracked.otherAccountRunning(this.current())) {
      this.oldLoginsGone.forEach((listener) => listener())
    }
  }

  /** A chat's agy spawned on `key`; one whose preparation failed says so in that chat. */
  readonly spawned = (
    process: Process,
    chat: { sessionId: string; key?: string; prepared?: AgyPreparedLogin }
  ): void => {
    // One on a login no saved account names (another home or store, a key) writes none of theirs back.
    if (chat.key === undefined) {
      this.tracked.deleteProcess(process, this.selected, { exited: false })
    } else if (this.tracked.hasProcess(process)) {
      const markDrifting = chat.prepared?.failure === undefined
      if (this.tracked.setProcess(process, chat.key, this.selected, { markDrifting })) {
        this.emitDriftingChanged()
      }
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
    return () => this.notMoved.delete(listener)
  }

  /** The last agy Orca started on an account other than the selected one exited: one that
   *  refreshed its token may have written its login back over the selected account's. */
  onOldLoginsGone(listener: () => void): () => void {
    this.oldLoginsGone.add(listener)
    return () => this.oldLoginsGone.delete(listener)
  }

  /** Whether any live Orca-started agy process is currently tracked for `key`. */
  readonly hasTrackedProcess = (key: string): boolean => this.tracked.hasTrackedProcess(key)

  /** Whether any live Orca-started agy process is currently tracked on another/unknown account. */
  readonly hasOtherAccountRunning = (target: string | null = this.current()): boolean =>
    this.tracked.otherAccountRunning(target)

  private emitDriftingChanged(): void {
    for (const listener of this.driftingChanged) {
      try {
        listener()
      } catch (error) {
        console.warn('[antigravity] a drifting-account listener failed:', error)
      }
    }
  }

  private notify(): void {
    const revision = this.revision
    const committed = (): boolean => this.revision === revision
    for (const listener of this.listeners) {
      try {
        listener(committed)
      } catch (error) {
        console.warn('[antigravity] a listener for the selected account failed:', error)
      }
    }
  }
}

/** The host's own agy, which chats on agy's home and on Orca's homes share. */
export const AGY_HOST_SELECTION = new AgyAccountSelection()
