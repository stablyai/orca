import { AtRestCommandDemand } from './at-rest-command-demand'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  type AtRestCommandEntry as Entry,
  atRestCommandEntryReadable,
  withKnownAtRestCommands
} from './at-rest-command-entry'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import {
  ChatFolderAsleepError,
  chatPassiveReadFolder,
  isChatFolder
} from '../../../runtime/agent-session/records/agent-session-passive-read-folder'
import type {
  AtRestCommandChange,
  StructuredAgentSessionAtRestCommands
} from './structured-agent-session-at-rest-commands'
import { atRestCommandContextReady } from './at-rest-command-context'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { runAsWslMovedChat } from '../../../wsl/host-lifecycle/wsl-moved-chat-scope'
import { rescanIfStampChanged, stampBeforeScan } from './at-rest-command-stamp'
import type { AtRestCommandScan, AtRestCommandSource } from './at-rest-command-source'

export type { AtRestCommandScan }

/** Running chats supply their own lists; rescan resting folders/accounts after this TTL. */
const AT_REST_COMMANDS_TTL_MS = 5 * 60_000
/** Retry failures before the full TTL can hide commands, but only a few times: a folder that never answers would rescan forever. */
const FAILED_SCAN_RETRY_MS = 10_000
const MAX_FAILED_SCANS = 3
/** Long past any TTL, so a shown chat never loses its list to eviction between reads. */
const EVICT_UNREAD_MS = 60 * 60_000
/** Phones read once per menu; finish within their request timeout. */
export const AT_REST_COMMANDS_READ_BUDGET_MS = 10_000

/** Cache commands from each resting chat’s launch folder; publish changed scan results. */
export class AtRestCommandCatalog implements StructuredAgentSessionAtRestCommands {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(change?: AtRestCommandChange) => void>()
  private generation = 0
  private nextEviction = Number.NEGATIVE_INFINITY
  private disposed = false

  constructor(private readonly source: AtRestCommandSource) {}

  retireContext = (workspaceId?: string): void => {
    // One folder's retirement keeps the launch context other folders' probes share.
    if (workspaceId === undefined) {
      this.generation += 1
    }
    for (const [key, entry] of this.entries) {
      if (workspaceId !== undefined && entry.workspaceId !== workspaceId) {
        continue
      }
      this.entries.delete(key)
      entry.attempt?.abort()
      entry.settled.forEach((done) => done())
    }
    queueMicrotask(() => {
      if (!this.disposed) {
        this.listeners.forEach((listener) =>
          listener({
            retired: (record) =>
              this.source.accepts(record) &&
              (workspaceId === undefined || record.location.workspaceId === workspaceId)
          })
        )
      }
    })
  }

  dispose = (): void => {
    this.disposed = true
    this.retireContext()
    this.listeners.clear()
    this.source.dispose?.()
  }

  read = (record: AgentSessionRecord): AgentSessionSlashCommand[] | undefined =>
    this.readEntry(record)?.commands

  snapshot = (record: AgentSessionRecord) => {
    const entry = this.source.accepts(record) ? this.entries.get(this.key(record)) : undefined
    return {
      commands: entry?.commands,
      commandsPending: entry?.scanning ?? false,
      retryableFailure:
        entry !== undefined &&
        !entry.scanning &&
        entry.commands === undefined &&
        entry.failures > 0 &&
        this.canRetry(entry)
    }
  }

  settled = async (record: AgentSessionRecord, budgetMs: number, independent = false) => {
    const deadline = Date.now() + budgetMs
    // Menu opens only; dispose empties entries, so a disposed catalog finds none.
    const opened =
      independent && this.source.accepts(record) ? this.entries.get(this.key(record)) : undefined
    if (opened && this.source.stamp) {
      const owned = (): boolean => this.entries.get(opened.key) === opened
      await rescanIfStampChanged(opened, this.source.stamp, owned, () =>
        this.scanInto(opened, record, true)
      )
    }
    for (;;) {
      const entry = this.readEntry(record, independent)
      if (!entry) {
        return undefined
      }
      await atRestCommandEntryReadable(entry, deadline - Date.now())
      if (this.entries.get(entry.key) === entry) {
        return entry.commands
      }
      if (this.disposed || Date.now() >= deadline) {
        return undefined
      }
    }
  }

  onChange = (listener: (change?: AtRestCommandChange) => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // Folder pins and accounts can expose different skills.
  private key(record: AgentSessionRecord): string {
    return JSON.stringify([
      record.provider,
      // A selected account changes through retireContext, not per chat.
      this.source.resolveAccountHome ? null : record.accountHome,
      record.location.workspaceId,
      agentSessionPinnedLaunchDirectory(record)
    ])
  }

  private readEntry(record: AgentSessionRecord, independent = false): Entry | undefined {
    if (this.disposed || !this.source.accepts(record)) {
      return undefined
    }
    const now = this.now()
    const key = this.key(record)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        key,
        workspaceId: record.location.workspaceId,
        generation: this.generation,
        scannedAt: Number.NEGATIVE_INFINITY,
        failures: 0,
        scanning: false,
        lastReadAt: now,
        settled: new Set()
      }
      this.entries.set(key, entry)
    }
    entry.lastReadAt = now
    this.evictUnread(now)
    if (
      !entry.scanning &&
      (independent || !this.source.requireExplicitRead) &&
      now - entry.scannedAt >= AT_REST_COMMANDS_TTL_MS
    ) {
      this.scanInto(entry, record, independent)
    }
    if (independent) {
      entry.demand?.request()
    }
    return entry
  }

  private evictUnread(now: number): void {
    const age = this.source.evictUnreadMs
    if (age === null || now < this.nextEviction) {
      return
    }
    this.nextEviction = now + AT_REST_COMMANDS_TTL_MS
    for (const [key, entry] of this.entries) {
      if (!entry.scanning && now - entry.lastReadAt >= (age ?? EVICT_UNREAD_MS)) {
        this.entries.delete(key)
      }
    }
  }

  private scanInto(entry: Entry, record: AgentSessionRecord, independent: boolean): void {
    const demand = new AtRestCommandDemand(independent)
    entry.demand = demand
    const attempt = new AbortController()
    entry.attempt = attempt
    const owns = (): boolean => !this.disposed && this.entries.get(entry.key) === entry
    const isCurrent = (): boolean => owns() && !attempt.signal.aborted
    let staleWhileScanning = false
    const stale = (): void => {
      if (!owns() || entry.demand !== demand) {
        return
      }
      if (entry.scanning) {
        staleWhileScanning = true
      } else {
        this.scanInto(entry, record, false)
      }
    }
    const listedEarly = (commands: AgentSessionSlashCommand[]): void => {
      if (!isCurrent()) {
        return
      }
      entry.listedEarly = true
      this.publish(entry, withKnownAtRestCommands(entry, commands), true)
      entry.settled.forEach((done) => done())
    }
    const timeoutMs = this.source.scanTimeoutMs ?? AT_REST_COMMANDS_TTL_MS
    let finished = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let timerStartedAt = this.now()
    let remainingMs = timeoutMs
    let heldCount = 0
    const armTimer = (delayMs: number): void => {
      if (finished || attempt.signal.aborted) {
        return
      }
      timerStartedAt = this.now()
      timer = setTimeout(() => attempt.abort(new Error('Command discovery timed out')), delayMs)
    }
    armTimer(remainingMs)
    const holdTimeout = (until: Promise<void>): void => {
      if (finished || attempt.signal.aborted) {
        return
      }
      if (heldCount === 0 && timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
        remainingMs = Math.max(1, remainingMs - Math.max(0, this.now() - timerStartedAt))
      }
      heldCount += 1
      void until.finally(() => {
        heldCount = Math.max(0, heldCount - 1)
        if (heldCount === 0 && !finished && !attempt.signal.aborted) {
          armTimer(remainingMs)
        }
      })
    }
    let admittedAt: number | undefined
    const admitted = (): void => {
      admittedAt ??= this.now()
    }
    entry.scanning = true
    const scan = async (): Promise<AtRestCommandScan & { stamped?: Entry['stamped'] }> => {
      const wait = <T>(work: Promise<T>): Promise<T> =>
        waitForPromiseWithSignal(work, attempt.signal)
      await wait(Promise.resolve(atRestCommandContextReady()))
      const cwd = await wait(chatPassiveReadFolder(record, this.source.resolveWorkspacePath))
      const exists = await wait(isChatFolder(cwd))
      const accountHome =
        (await wait(Promise.resolve(this.source.resolveAccountHome?.()))) ?? record.accountHome
      const chat = { ...record, accountHome }
      attempt.signal.throwIfAborted()
      if (!exists) {
        if (this.source.missingWorkspaceIsFailure) {
          throw new Error('Command discovery workspace unavailable')
        }
        return { commands: undefined, fromAgent: false }
      }
      const stamped = await wait(stampBeforeScan(this.source.stamp, chat, cwd, attempt.signal))
      const answer = await wait(
        this.source.scan(
          chat,
          cwd,
          isCurrent,
          entry.generation,
          attempt.signal,
          admitted,
          demand,
          stale,
          listedEarly,
          holdTimeout
        )
      )
      attempt.signal.throwIfAborted()
      return { ...answer, stamped }
    }
    void runAsWslMovedChat(record.location, scan)
      .then(
        ({ commands, fromAgent, stamped }) => {
          if (!isCurrent()) {
            return
          }
          entry.scannedAt = admittedAt ?? this.now()
          entry.failures = 0
          entry.stamped = stamped
          // Refresh settles even when fallback cannot supersede an agent-provided list.
          if (entry.fromAgent && !fromAgent) {
            return
          }
          this.publish(entry, commands, fromAgent)
        },
        (error: unknown) => {
          if (!owns()) {
            return
          }
          // A stopped distro is no failure: its folder reads as soon as it runs.
          const asleep = error instanceof ChatFolderAsleepError
          entry.failures += asleep ? 0 : 1
          entry.scannedAt = this.canRetry(entry)
            ? this.now() - AT_REST_COMMANDS_TTL_MS + FAILED_SCAN_RETRY_MS
            : this.now()
          if (!asleep) {
            console.warn(`[${this.source.label}] reading the at-rest \`/\` commands failed:`, error)
          }
        }
      )
      .finally(() => {
        finished = true
        clearTimeout(timer)
        entry.attempt = undefined
        entry.scanning = false
        entry.settled.forEach((done) => done())
        if (entry.listedEarly) {
          entry.listedEarly = false
          // Menus that read the early rows as pending read once more, now settled.
          if (owns()) {
            this.listeners.forEach((listener) =>
              listener({
                retired: (chat) => this.source.accepts(chat) && this.key(chat) === entry.key
              })
            )
          }
        }
        if (staleWhileScanning) {
          stale()
        }
      })
  }

  private publish(entry: Entry, commands: Entry['commands'], fromAgent: boolean): void {
    entry.fromAgent = fromAgent
    if (JSON.stringify(commands) !== JSON.stringify(entry.commands)) {
      entry.commands = commands
      this.listeners.forEach((listener) => listener())
    }
  }

  private now(): number {
    return this.source.now?.() ?? Date.now()
  }

  private canRetry(entry: Entry): boolean {
    const limit = this.source.maxFailedScans
    return limit === null || entry.failures < (limit ?? MAX_FAILED_SCANS)
  }
}
