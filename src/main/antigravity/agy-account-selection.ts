// Which saved account an `agy acp` on this host launched on. Saved accounts swap agy's one login
// inside one home, so the home can't tell; the selected saved account names it. A chat that
// launched on another account moves to the selected one at its next send.

import { providerRelayRunningChats } from '../provider-relay/provider-relay-running-chats'

type SelectionChangedListener = (committed: () => boolean) => void
type Vault = {
  selectedAccountId: string | null
  accounts: readonly { id: string; email: string | null }[]
}
/** The shortest gap between asks of the hosts' lists about relayed agys whose exit went unproven. */
const UNPROVEN_EXIT_RECHECK_MS = 2 * 60_000

/** `outcomeLost`: the host couldn't prove the exit, so the agy may still run on its login. */
type Process = { onExit(listener: (exit?: { outcomeLost?: true }) => void): void }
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
  private readVault: (() => Promise<unknown>) | null = null
  private readonly listeners = new Set<SelectionChangedListener>()
  private readonly processes = new Map<Process, string>()
  /** How many tracked processes run on each account, so a check never walks them all. */
  private readonly perAccount = new Map<string, number>()
  /** A chat's relayed agy whose exit the host couldn't prove: counted until that chat's next agy
   *  spawns or every terminal host lists none running for the chat. */
  private readonly unproven = new Map<string, Process>()
  private readonly chats = new Map<Process, string>()
  private readonly exited = new WeakSet<Process>()
  /** Exited unproven before `spawned` named its chat. */
  private readonly lostBeforeSpawned = new WeakSet<Process>()
  /** Run by a terminal host as this relay, so its lists can prove it gone. */
  private readonly relayIds = new WeakMap<Process, string>()
  private recheck: ReturnType<typeof setTimeout> | null = null
  /** A list round is under way. */
  private rechecking = false
  private lastRecheck = Number.NEGATIVE_INFINITY
  private readonly oldLoginsGone = new Set<() => void>()
  private readonly notMoved = new Set<(chat: AgyChatNotMoved) => void>()
  // The selection the latest preparation failed to put agy's login on, until one reaches it or
  // another is selected: relaunching a chat for it would only fail again.
  private stuck: string | null = null

  /** How the selection is read before anything noted it. */
  readWith(read: () => Promise<unknown>): void {
    this.readVault = read
  }

  /** The vault as the host's account service last read or wrote it. */
  note(vault: Vault): void {
    this.emails = new Map(
      vault.accounts.flatMap((account) => (account.email ? [[account.id, account.email]] : []))
    )
    const before = this.selected
    this.selected = vault.selectedAccountId
    if (before !== undefined && before !== vault.selectedAccountId) {
      this.stuck = null
      this.revision += 1
      this.notify()
      this.recheckHeld()
    }
  }

  /** What a start records: the account it launches on. */
  readonly atLaunch = async (): Promise<string> => {
    if (this.selected === undefined) {
      await this.readVault?.().catch(() => undefined)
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
      this.recheckHeld()
    }
  }

  /** The saved account's email, when it has one. */
  email(key: string): string | null {
    return this.emails.get(key) ?? null
  }

  /** Listeners hear each new selection with `committed`, false once a later one replaced it. */
  onChanged(listener: SelectionChangedListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** An agy process Orca started now, on the selected account until `spawned` says otherwise. */
  readonly started = (process: Process): void => {
    this.track(process, this.current() ?? NONE)
    this.recheckHeld()
    process.onExit((exit) => {
      const chat = this.chats.get(process)
      this.chats.delete(process)
      this.exited.add(process)
      // Still counted as running: no restore of the selected login is trusted over it.
      if (exit?.outcomeLost && this.processes.has(process)) {
        if (chat === undefined) {
          // A chat's `spawned` follows its start synchronously; anything else (a listing) ends here.
          this.lostBeforeSpawned.add(process)
          queueMicrotask(() => this.lostBeforeSpawned.delete(process) && this.ended(process))
        } else {
          this.holdUnproven(chat, process)
        }
        return
      }
      this.ended(process)
    })
  }

  /** Only a relayed agy is held: the hosts' lists can prove it gone. One spawned directly has no
   *  such proof, so its lost exit ends it as before. */
  private holdUnproven(chat: string, process: Process): void {
    if (!this.relayIds.has(process)) {
      this.ended(process)
      return
    }
    this.unproven.set(chat, process)
    // Its daemon may still list it a moment after the loss, so the first ask waits a round.
    this.recheckHeld(UNPROVEN_EXIT_RECHECK_MS)
  }

  /**
   * Asks the hosts' lists about the held agys when something happens that a restore could follow:
   * one is held, an agy starts, or the selection changes. Never on an idle timer: an unchanged
   * answer waits for the next such event. At most one ask per UNPROVEN_EXIT_RECHECK_MS; one that
   * comes sooner is deferred to the end of that gap.
   */
  private recheckHeld(atLeast = 0): void {
    if (this.unproven.size === 0 || this.recheck || this.rechecking) {
      return
    }
    const wait = Math.max(atLeast, this.lastRecheck + UNPROVEN_EXIT_RECHECK_MS - Date.now(), 0)
    this.recheck = setTimeout(() => {
      this.recheck = null
      this.rechecking = true
      this.lastRecheck = Date.now()
      // Only holds from before the lists were asked for: a later one may be missing from them.
      const asked = [...this.unproven]
      void providerRelayRunningChats(
        asked.map(([chat, process]) => ({ chatKey: chat, relayId: this.relayIds.get(process) }))
      )
        .catch(() => null)
        .then((running) => {
          this.rechecking = false
          for (const [chat, process] of asked) {
            if (running && !running.has(chat) && this.unproven.get(chat) === process) {
              this.unproven.delete(chat)
              this.ended(process)
            }
          }
          // One held while this round was out (a chat's newer agy too) was never asked about.
          const askedAgys = new Set(asked.map(([, process]) => process))
          if ([...this.unproven.values()].some((process) => !askedAgys.has(process))) {
            this.recheckHeld()
          }
        })
    }, wait)
    this.recheck.unref?.()
  }

  private ended(process: Process): void {
    const key = this.processes.get(process)
    this.untrack(process)
    if (key !== undefined && key !== this.current() && !this.otherAccountRunning()) {
      this.oldLoginsGone.forEach((listener) => listener())
    }
  }

  /** A chat's agy spawned on `key`; one whose preparation failed says so in that chat. */
  readonly spawned = (
    process: Process,
    chat: { sessionId: string; key?: string; prepared?: AgyPreparedLogin; relayId?: string }
  ): void => {
    // The chat's agy again: one before it whose exit went unproven is gone now.
    const earlier = this.unproven.get(chat.sessionId)
    this.unproven.delete(chat.sessionId)
    if (chat.relayId !== undefined) {
      this.relayIds.set(process, chat.relayId)
    }
    // One that already exited (before its attach finished) is held only if that exit went unproven.
    if (!this.exited.has(process)) {
      this.chats.set(process, chat.sessionId)
    }
    // One on a login no saved account names (another home or store, a key) writes none of theirs back.
    if (chat.key === undefined) {
      this.untrack(process)
    } else if (this.processes.has(process)) {
      this.track(process, chat.key)
    }
    if (earlier && earlier !== process) {
      this.ended(earlier)
    }
    // Nothing left to prove gone: no list round for it.
    if (this.recheck && this.unproven.size === 0) {
      clearTimeout(this.recheck)
      this.recheck = null
    }
    if (this.lostBeforeSpawned.delete(process) && this.processes.has(process)) {
      this.holdUnproven(chat.sessionId, process)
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

  private track(process: Process, key: string): void {
    this.untrack(process)
    this.processes.set(process, key)
    this.perAccount.set(key, (this.perAccount.get(key) ?? 0) + 1)
  }

  private untrack(process: Process): void {
    const key = this.processes.get(process)
    if (key === undefined) {
      return
    }
    this.processes.delete(process)
    const left = (this.perAccount.get(key) ?? 1) - 1
    if (left > 0) {
      this.perAccount.set(key, left)
    } else {
      this.perAccount.delete(key)
    }
  }

  private otherAccountRunning(): boolean {
    const current = this.current()
    // Unknown selection: every running agy is on another account.
    return this.perAccount.size > (current !== null && this.perAccount.has(current) ? 1 : 0)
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
