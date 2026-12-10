import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import type {
  FileWithMtime,
  SessionFileDiscovery,
  UnlimitedOverflowSink
} from '../session-scanner-types'
import { sessionSortTime } from '../parsing/session-scanner-accumulator'
import { sessionAliasKey } from '../parsing/session-root-dedup'
import { parsedSessionCacheRows } from '../parsing/session-scanner-candidate-parse'
import { hashGroup, losingMembers, shallowPatch } from './unlimited-session-record'
import { CodexCompactListing } from './codex-compact-listing'
import {
  peekSessionParseCacheEntry,
  sessionParseCacheInvalidationListeners,
  sessionParseCacheTranscriptPath
} from '../parse-cache/session-parse-cache-store'
import { withAntigravityArtifactPaths } from '../scanners/antigravity/antigravity-session-artifacts'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'

const FILL_BATCH_FILES = 500
const MAX_PINNED_ROWS = 2_048

// The full row lives in the parse cache; `patch` holds what the scan changed after the cache (host, enrichment).
type UnlimitedSessionRecord = {
  key: string
  sortMs: number
  group: number
  patch?: Record<string, unknown>
  row?: AiVaultSession
}

type PendingRoot = { agent: SessionFileDiscovery['agent']; rootDir: string; files: FileWithMtime[] }

/**
 * One Unlimited scan's index: discovery streams files here in batches, each batch is parsed through the
 * cache and dropped, and only a small record per session stays until the list has been paged out.
 */
export class UnlimitedSessionIndex {
  private records: UnlimitedSessionRecord[] = []
  private readonly pending = new Map<string, PendingRoot>()
  private pendingFiles = 0
  private running: Promise<void> = Promise.resolve()
  private failure: { error: unknown } | null = null
  private discoveredPaths: Map<AiVaultAgent, string[]> | null
  // A transcript invalidated while the index lives keeps its last row, as a whole-list result would.
  private readonly pinned = new Map<string, AiVaultSession>()
  private codexListing = new CodexCompactListing()
  readonly dispose: () => void

  constructor(
    private readonly parseBatch: (discoveries: SessionFileDiscovery[]) => Promise<AiVaultSession[]>,
    keepDiscoveredPaths: boolean
  ) {
    this.discoveredPaths = keepDiscoveredPaths ? new Map() : null
    const pin = (key: string): void => {
      // Past the cap a page that misses fails the request rather than holding every changed row.
      if (this.pinned.has(key) || this.pinned.size >= MAX_PINNED_ROWS) {
        return
      }
      const session = peekSessionParseCacheEntry(key)?.session
      if (session) {
        this.pinned.set(key, session)
      }
    }
    sessionParseCacheInvalidationListeners.add(pin)
    this.dispose = () => {
      sessionParseCacheInvalidationListeners.delete(pin)
      this.pinned.clear()
      this.records = []
    }
  }

  sink(agent: SessionFileDiscovery['agent'], rootDir: string): UnlimitedOverflowSink {
    const id = `${agent}\0${rootDir}`
    return {
      add: (file) => {
        let root = this.pending.get(id)
        if (!root) {
          root = { agent, rootDir, files: [] }
          this.pending.set(id, root)
        }
        root.files.push(file)
        this.pendingFiles++
        this.notePath(agent, file.path)
      },
      settle: () => this.settle(false)
    }
  }

  /** Codex files from several homes wait in a compact listing so copies of a rollout parse together. */
  codexSink(rootDir: string): UnlimitedOverflowSink {
    return {
      add: (file) => {
        this.codexListing.add(rootDir, file)
        this.notePath('codex', file.path)
      },
      settle: () => Promise.resolve()
    }
  }

  /** Waits for every streamed file, then hands over their paths for the journal's native-coverage check. */
  async finishDiscovery(): Promise<ReadonlyMap<AiVaultAgent, readonly string[]>> {
    await this.settle(true)
    await this.running
    this.throwIfFailed()

    const paths = this.discoveredPaths ?? new Map<AiVaultAgent, string[]>()
    this.discoveredPaths = null
    return paths
  }

  private notePath(agent: AiVaultAgent, path: string): void {
    const list = this.discoveredPaths?.get(agent)
    if (list) {
      list.push(path)
    } else {
      this.discoveredPaths?.set(agent, [path])
    }
  }

  /** After discovery has released its per-file bookkeeping: parse the Codex listing by rollout name. */
  async parseCodexListing(): Promise<void> {
    const listing = this.codexListing
    this.codexListing = new CodexCompactListing()
    for (const chunk of listing.chunks(FILL_BATCH_FILES)) {
      this.addSessions(await this.parseBatch(chunk), chunk)
    }
  }

  // One batch parses while the next fills, so discovery never queues the whole tree.
  private async settle(force: boolean): Promise<void> {
    while (this.pendingFiles >= FILL_BATCH_FILES || (force && this.pendingFiles > 0)) {
      await this.running
      this.throwIfFailed()
      if (this.pendingFiles >= FILL_BATCH_FILES || (force && this.pendingFiles > 0)) {
        const batch = [...this.pending.values()]
        this.pending.clear()
        this.pendingFiles = 0
        this.running = this.parseBatch(batch.map((root) => ({ ...root }))).then(
          (sessions) => this.addSessions(sessions, batch),
          (error: unknown) => {
            this.failure ??= { error }
          }
        )
      }
    }
  }

  private throwIfFailed(): void {
    if (this.failure) {
      throw this.failure.error
    }
  }

  addSessions(
    sessions: readonly AiVaultSession[],
    roots: readonly Pick<PendingRoot, 'files'>[] = []
  ): void {
    // Keep the discovery's path string rather than a warm row's decoded copy.
    const pathStrings =
      roots.length > 0
        ? new Map(roots.flatMap((root) => root.files.map((file) => [file.path, file.path])))
        : null
    for (const session of sessions) {
      const origin = parsedSessionCacheRows.get(session)
      const key = origin?.key ?? session.filePath
      const cached = origin?.cached
      const record: UnlimitedSessionRecord = {
        key: pathStrings?.get(key) ?? key,
        sortMs: sessionSortTime(session),
        group: hashGroup(sessionAliasKey(session) ?? session.id)
      }
      if (cached && this.pinned.has(record.key)) {
        // Invalidated before this parse: the fresh row replaces the pinned older one.
        this.pinned.set(record.key, cached)
      }
      if (!cached) {
        record.row = session
      } else if (cached !== session) {
        const patch = shallowPatch(cached, session)
        if (patch) {
          record.patch = patch
        }
      }
      this.records.push(record)
    }
  }

  get size(): number {
    return this.records.length
  }

  filePaths(): Set<string> {
    return new Set(
      this.records.map(
        (record) => record.row?.filePath ?? sessionParseCacheTranscriptPath(record.key)
      )
    )
  }

  /** Settle alias groups across batches, then order the list as one sorted array. */
  async finish(signal?: AbortSignal): Promise<void> {
    const byGroup = this.records.map((_, index) => index)
    byGroup.sort((left, right) => this.records[left].group - this.records[right].group)
    const dropped = new Set<number>()
    let loads = 0
    for (let start = 0; start < byGroup.length;) {
      let end = start + 1
      while (
        end < byGroup.length &&
        this.records[byGroup[end]].group === this.records[byGroup[start]].group
      ) {
        end++
      }
      if (end - start > 1) {
        throwIfAiVaultScanCancelled(signal)
        const members = byGroup.slice(start, end).sort((left, right) => left - right)
        for (const index of losingMembers(
          members.map((index) => [index, this.load(this.records[index])])
        )) {
          dropped.add(index)
        }
        loads += members.length
        if (loads >= 1024) {
          loads = 0
          await yieldToEventLoop()
        }
      }
      start = end
    }
    this.records = this.records.filter((_, index) => !dropped.has(index))
    this.records.sort(
      (left, right) =>
        right.sortMs - left.sortMs || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
    )
  }

  async *pages(
    pageSize: number,
    discoveries: readonly SessionFileDiscovery[],
    signal?: AbortSignal
  ): AsyncGenerator<AiVaultSession[]> {
    const artifactDiscoveries = discoveries
      .filter((discovery) => discovery.antigravityArtifactPaths?.size)
      .map((discovery) => ({ ...discovery, files: [], scopeFiles: undefined }))
    const records = this.records
    this.records = []
    try {
      for (let start = 0; start < records.length; start += pageSize) {
        throwIfAiVaultScanCancelled(signal)
        const page: AiVaultSession[] = []
        for (const record of records.slice(start, start + pageSize)) {
          const session = this.load(record)
          if (!session) {
            // Fail rather than send a list that silently lacks a row.
            throw new Error('History cache row unavailable; refresh to rescan.')
          }
          page.push(session)
        }
        yield withAntigravityArtifactPaths(page, artifactDiscoveries)
      }
    } finally {
      this.dispose()
    }
  }

  private load(record: UnlimitedSessionRecord): AiVaultSession | null {
    if (record.row) {
      return record.row
    }
    // Writes were confirmed before paging and invalidated rows are pinned, so a miss is a read failure.
    const cached = this.pinned.get(record.key) ?? peekSessionParseCacheEntry(record.key)?.session
    if (!cached) {
      return null
    }
    return record.patch ? Object.assign({}, cached, record.patch) : cached
  }
}
