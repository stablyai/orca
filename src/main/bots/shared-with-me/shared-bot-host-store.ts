// The agents other people shared with this Orca account, one entry per share: this device's keys for it,
// the host's offer and the relay resume credential. Kept apart from the paired-server registry, which
// older builds read and would dial as a paired server. It holds each share's keys, so a save keeps
// every field and entry this build can't read, as written.
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import type { BotShareAnswered } from '../../../shared/bots/bot-team-shares'
import { writeSecureFileAsync } from '../../../shared/secure-storage/secure-file-async-write'
import { isMissingFileError } from '../../runtime/rpc/server/pairing/device-registry-corruption'
import {
  accountIdOf,
  claimUnassignedRows,
  declinedKey,
  KeptStatus,
  NOTHING_KEPT,
  parseSharedBotHostsFile,
  shareIdOf,
  type DeclinedRow,
  type ParsedSharedBotHostsFile,
  type SharedBotHostEntry,
  type SharedBotKeptStatus
} from './shared-bot-host-file'

export {
  newSharedBotHostEntry,
  SharedBotHeldMessage,
  sharedBotHostKey,
  type SharedBotHostEntry,
  type SharedBotKeptStatus,
  type SharedBotPhone
} from './shared-bot-host-file'

export const SHARED_BOT_HOSTS_FILENAME = 'shared-bot-hosts.json'

export type SharedBotHostStoreOptions = {
  /** Signed-in Orca account to scope reads and writes to; omitted for unscoped access. */
  account?: () => string | null
  /** Whether legacy rows with no account may be claimed now (e.g. while team sharing is on). */
  canClaim?: () => boolean
}

/** Read once at start; every change is kept in memory at once and written behind, in order. */
export class SharedBotHostStore {
  private readonly path: string
  private readonly account?: () => string | null
  private readonly canClaim: () => boolean
  private entries: SharedBotHostEntry[] = []
  private declinedAt = new Map<string, DeclinedRow>()
  private kept = NOTHING_KEPT
  // False when the last load met a share it could not read, so the kept list is not every share.
  private readWhole = true
  // The file is there but not one this build reads: it is never written over.
  private unreadable = false
  private loaded = false
  private hasUnassigned = false
  private writes: Promise<void> = Promise.resolve()
  // Hosts whose share ended this launch: their calls still answer, as no longer shared.
  private readonly removed = new Set<string>()
  private readonly removedListeners = new Set<() => void>()

  constructor(userDataPath: string, options: SharedBotHostStoreOptions = {}) {
    this.path = join(userDataPath, SHARED_BOT_HOSTS_FILENAME)
    this.account = options.account
    this.canClaim = options.canClaim ?? (() => true)
  }

  async load(): Promise<void> {
    let file: ParsedSharedBotHostsFile | null = null
    let setAside = false
    try {
      file = parseSharedBotHostsFile(await readFile(this.path, 'utf8'))
    } catch (error) {
      // No file is no shares.
      if (isMissingFileError(error)) {
        this.entries = []
        this.declinedAt = new Map()
        this.kept = NOTHING_KEPT
        this.unreadable = false
        this.readWhole = true
        this.hasUnassigned = false
        this.loaded = true
        return
      }
      // Not JSON: set aside for recovery by hand, so a fresh file can take new shares.
      if (error instanceof SyntaxError) {
        try {
          await rename(this.path, `${this.path}.corrupt-${Date.now()}`)
          setAside = true
        } catch (moveError) {
          console.warn(
            '[shared-agents] could not set aside an unreadable shared agents file',
            moveError
          )
        }
      }
    }
    this.entries = file?.entries ?? []
    this.declinedAt = file?.declined ?? new Map()
    this.kept = file?.kept ?? NOTHING_KEPT
    this.unreadable = file === null && !setAside
    this.readWhole = file !== null && file.kept.shares.length === 0
    this.loaded = true
    this.hasUnassigned =
      this.account !== undefined &&
      (this.entries.some((entry) => entry.accountId === undefined) ||
        [...this.declinedAt.values()].some((row) => row.accountId === undefined))
    this.claimUnassigned()
    if (!this.readWhole) {
      console.warn(
        '[shared-agents] some shared agents could not be read; they are kept as they were'
      )
    }
  }

  /** Assigns rows loaded from an older file (no accountId) to `targetAccountId` or the signed-in account. */
  claimUnassigned(targetAccountId?: string): boolean {
    if (!this.loaded || this.unreadable || !this.hasUnassigned) {
      return false
    }
    const accountId = targetAccountId ?? (this.canClaim() ? (this.account?.() ?? null) : null)
    if (!accountId) {
      return false
    }
    const migrated = claimUnassignedRows(this.entries, this.declinedAt, accountId)
    this.hasUnassigned = false
    if (!migrated) {
      return false
    }
    this.declinedAt = migrated.declinedAt
    this.write(migrated.entries)
    return true
  }

  /** Whether the last load read every kept share, so one missing from `list` is not kept. */
  readEveryShare(): boolean {
    return this.readWhole
  }

  list(accountId?: string | null): readonly SharedBotHostEntry[] {
    if (accountId === undefined) {
      this.claimUnassigned()
    }
    if (!this.account) {
      return this.entries
    }
    const scope = accountId === undefined ? this.account() : accountId
    return scope ? this.entries.filter((entry) => entry.accountId === scope) : []
  }

  /** Environment ids of kept shares stored for accounts other than the currently signed-in one. */
  otherAccountsEnvironmentIds(): string[] {
    if (!this.account) {
      return []
    }
    const scope = this.account()
    return this.entries
      .filter((entry) => scope === null || entry.accountId !== scope)
      .map((entry) => entry.environmentId)
  }

  /** Environment ids of every kept share stored across all accounts. */
  allEnvironmentIds(): string[] {
    return this.entries.map((entry) => entry.environmentId)
  }

  get(shareId: string, accountId?: string): SharedBotHostEntry | undefined {
    if (accountId === undefined) {
      this.claimUnassigned()
    }
    if (!this.account) {
      return this.entries.find((entry) => entry.shareId === shareId)
    }
    const scope = accountId ?? this.account()
    return scope
      ? this.entries.find((entry) => entry.shareId === shareId && entry.accountId === scope)
      : undefined
  }

  /** Whether the file keeps an entry for `shareId` this build can't read: another build's, with its
   *  keys. This build neither offers, accepts nor keeps a second entry for it. */
  hasUnread(shareId: string, accountId?: string): boolean {
    if (this.unreadable) {
      return true
    }
    const scope = this.account ? (accountId ?? this.account()) : undefined
    return this.kept.shares.some((raw) => {
      if (shareIdOf(raw) !== shareId) {
        return false
      }
      if (!this.account) {
        return true
      }
      const owner = accountIdOf(raw)
      return owner === undefined || owner === scope
    })
  }

  /** Share ids of the entries this build can't read for the active (or given) account. */
  unreadShareIds(accountId?: string): string[] {
    const scope = this.account ? (accountId ?? this.account()) : undefined
    if (this.account && !scope) {
      return []
    }
    return this.kept.shares.flatMap((raw) => {
      const shareId = shareIdOf(raw)
      if (typeof shareId !== 'string' || (this.account && accountIdOf(raw) !== scope)) {
        return []
      }
      return [shareId]
    })
  }

  put(entry: SharedBotHostEntry): void {
    this.claimUnassigned()
    const scope = this.account ? (entry.accountId ?? this.account()) : undefined
    if (this.account && !scope) {
      return
    }
    if (this.hasUnread(entry.shareId, scope ?? undefined)) {
      console.warn('[shared-agents] not keeping a second entry for a share this Orca cannot read')
      return
    }
    const stamped =
      this.account && entry.accountId !== scope ? { ...entry, accountId: scope! } : entry
    this.removed.delete(stamped.environmentId)
    this.write([
      ...this.entries.filter(
        (other) =>
          !(other.shareId === stamped.shareId && (!this.account || other.accountId === scope))
      ),
      stamped
    ])
  }

  /** Keeps the host's status answer with its share; written only when it changed. */
  keepStatus(environmentId: string, status: SharedBotKeptStatus): void {
    const entry = this.list().find((other) => other.environmentId === environmentId)
    const kept = KeptStatus.safeParse(status).data
    if (entry && kept && JSON.stringify(entry.status) !== JSON.stringify(kept)) {
      this.put({ ...entry, status: kept })
    }
  }

  remove(shareIds: ReadonlySet<string>, accountId?: string): void {
    if (accountId === undefined) {
      this.claimUnassigned()
    }
    const scope = this.account ? (accountId ?? this.account()) : undefined
    if (this.account && !scope) {
      return
    }
    const matchesEntry = (entry: SharedBotHostEntry): boolean =>
      shareIds.has(entry.shareId) && (!this.account || entry.accountId === scope)
    const matchesUnread = (raw: unknown): boolean => {
      const shareId = shareIdOf(raw)
      return (
        typeof shareId === 'string' &&
        shareIds.has(shareId) &&
        (!this.account || accountIdOf(raw) === scope)
      )
    }
    for (const entry of this.entries.filter(matchesEntry)) {
      this.removed.add(entry.environmentId)
    }
    // An ended share's unread entry goes with it: its keys open nothing any more.
    const unread = this.kept.shares.filter((raw) => !matchesUnread(raw))
    const unreadGone = unread.length !== this.kept.shares.length
    this.kept = { ...this.kept, shares: unread }
    if (unreadGone || this.entries.some(matchesEntry)) {
      this.write(this.entries.filter((entry) => !matchesEntry(entry)))
      for (const listener of this.removedListeners) {
        listener()
      }
    }
  }

  /** Called once kept shares were removed (ended or revoked), after `list` stopped naming them. */
  onRemoved(listener: () => void): () => void {
    this.removedListeners.add(listener)
    return () => this.removedListeners.delete(listener)
  }

  /** Keeps that this account declined the share at `at`, so it is never offered again. */
  decline(shareId: string, at: number): void {
    this.claimUnassigned()
    const scope = this.account ? this.account() : undefined
    if (this.account && !scope) {
      return
    }
    const key = declinedKey(shareId, scope ?? undefined)
    if (!this.hasUnread(shareId, scope ?? undefined) && !this.declinedAt.has(key)) {
      this.declinedAt.set(
        key,
        scope ? { shareId, accountId: scope, declinedAt: at } : { shareId, declinedAt: at }
      )
      this.write(this.entries)
    }
  }

  /** This account's answer to the share, for `botShareUsable`. */
  answer(shareId: string, accountId?: string): BotShareAnswered {
    if (accountId === undefined) {
      this.claimUnassigned()
    }
    const scope = this.account ? (accountId ?? this.account()) : undefined
    if (this.account && !scope) {
      return {}
    }
    const declinedAt = this.declinedAt.get(declinedKey(shareId, scope ?? undefined))?.declinedAt
    return declinedAt === undefined ? {} : { declinedAt }
  }

  /** Whether `environmentId` named a share this launch removed. */
  wasRemoved(environmentId: string): boolean {
    return this.removed.has(environmentId)
  }

  /** Every write so far is on disk. */
  flushed(): Promise<void> {
    return this.writes
  }

  private write(entries: SharedBotHostEntry[]): void {
    // Memory follows only what the file keeps: an unsaved entry would pair with keys nothing keeps.
    if (this.unreadable) {
      console.warn('[shared-agents] not saving shared agents over a file this Orca cannot read')
      return
    }
    this.entries = entries
    const declined = [...this.declinedAt.values(), ...this.kept.declined]
    const contents = JSON.stringify(
      { ...this.kept.top, v: 1, shares: [...entries, ...this.kept.shares], declined },
      null,
      2
    )
    this.writes = this.writes
      .then(() => writeSecureFileAsync(this.path, contents))
      .then(
        () => undefined,
        (error: unknown) => console.warn('[shared-agents] could not save shared agents', error)
      )
  }
}
