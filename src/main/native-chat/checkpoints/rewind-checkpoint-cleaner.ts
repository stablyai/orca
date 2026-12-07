import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { isOutsideLocalGitRepository } from './git-checkpoint-cleanup'
import { deleteGitCheckpointRefs } from './git-checkpoint-restore'
import {
  checkpointScopeRefPrefix,
  CLEANUP_TIMEOUT_MS,
  combineCheckpointSignals,
  groupCheckpointRefsByWorkspace,
  MAX_READY_CHECKPOINTS_PER_SESSION,
  MAX_TOTAL_ROWS_PER_SESSION,
  workspaceLockKey,
  type WorkspaceLockMap
} from './rewind-checkpoint-budget'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

const EMPTY_CHECKPOINT_ROWS: RewindCheckpointRow[] = []
const RETRY_BACKOFF_MS = 60_000
const MAX_RETRY_BACKOFF_ENTRIES = 1_024
const NO_REPOSITORY_RECHECK_MS = 10 * 60_000
const MAX_NO_REPOSITORY_WORKSPACES = 128

type NoRepositoryWorkspace = { cwd: string; wslDistro: string | null; until: number }

/** Coalesced, durable ref/metadata cleanup that keeps cleanup debt in SQLite whenever Git deletion fails. */
export class RewindCheckpointCleaner {
  private readonly pendingPrunes = new Set<string>()
  private readonly retryAfter = new Map<string, number>()
  // Folders with no repo keep their debt untouched; skipping them here avoids Git, logs and row rewrites.
  private readonly noRepository = new Map<string, NoRepositoryWorkspace>()
  private drainingDeleting = false

  constructor(
    private readonly storage: RewindCheckpointStorage,
    private readonly workspaceLocks: WorkspaceLockMap,
    private readonly logger: StructuredAgentSessionLogger,
    private readonly now: () => number = () => Date.now()
  ) {}

  private isBackedOff(key: string): boolean {
    const until = this.retryAfter.get(key)
    if (until === undefined) {
      return false
    }
    if (this.now() >= until) {
      this.retryAfter.delete(key)
      return false
    }
    return true
  }

  private noteRetryBackoff(key: string): void {
    const until = this.now() + RETRY_BACKOFF_MS
    if (this.retryAfter.has(key)) {
      this.retryAfter.delete(key)
    } else if (this.retryAfter.size >= MAX_RETRY_BACKOFF_ENTRIES) {
      const oldest = this.retryAfter.keys().next().value
      if (oldest !== undefined) {
        this.retryAfter.delete(oldest)
      }
    }
    this.retryAfter.set(key, until)
  }

  private noRepositoryWorkspaces(): NoRepositoryWorkspace[] {
    const now = this.now()
    for (const [key, entry] of this.noRepository) {
      if (now >= entry.until) {
        this.noRepository.delete(key)
      }
    }
    return [...this.noRepository.values()]
  }

  private noteNoRepository(key: string, cwd: string, wslDistro: string | null): void {
    this.noRepository.delete(key)
    if (this.noRepository.size >= MAX_NO_REPOSITORY_WORKSPACES) {
      const oldest = this.noRepository.keys().next().value
      if (oldest !== undefined) {
        this.noRepository.delete(oldest)
      }
    }
    this.noRepository.set(key, { cwd, wslDistro, until: this.now() + NO_REPOSITORY_RECHECK_MS })
  }

  /** Without a repo, delete ref-less `missing` rows and mark the rest `deleting` once so a later drain retries them. */
  private async retainWithoutRepository(
    sessionId: string,
    itemIds: readonly string[],
    rowsByItemId: ReadonlyMap<string, RewindCheckpointRow>
  ): Promise<void> {
    const statusOf = (itemId: string) => rowsByItemId.get(itemId)?.status
    const refless = itemIds.filter((itemId) => statusOf(itemId) === 'missing')
    const unmarked = itemIds.filter((itemId) => {
      const status = statusOf(itemId)
      return status !== undefined && status !== 'missing' && status !== 'deleting'
    })
    if (refless.length > 0) {
      await this.storage
        .write({ kind: 'delete-exact', sessionId, itemIds: refless })
        .catch(() => {})
    }
    if (unmarked.length > 0) {
      await this.storage
        .write({ kind: 'mark-deleting', sessionId, itemIds: unmarked, capturedAt: this.now() })
        .catch(() => {})
    }
  }

  scheduleExcessPrune(sessionId: string): void {
    if (
      this.storage.readOnly ||
      this.storage.isClosed ||
      this.pendingPrunes.has(sessionId) ||
      this.isBackedOff(sessionId)
    ) {
      return
    }
    this.pendingPrunes.add(sessionId)
    void this.storage
      .read({
        kind: 'list-excess',
        sessionId,
        maxReady: MAX_READY_CHECKPOINTS_PER_SESSION,
        maxTotal: MAX_TOTAL_ROWS_PER_SESSION
      })
      .catch(() => EMPTY_CHECKPOINT_ROWS)
      .then((excess) =>
        excess.length > 0 ? this.deleteGroupedRefsAndRows(sessionId, excess) : undefined
      )
      .then(() => (this.isBackedOff(sessionId) ? undefined : this.drainDeletingCheckpoints()))
      .finally(() => {
        this.pendingPrunes.delete(sessionId)
      })
  }

  async drainDeletingCheckpoints(): Promise<void> {
    if (this.storage.readOnly || this.storage.isClosed || this.drainingDeleting) {
      return
    }
    this.drainingDeleting = true
    try {
      const pending = await this.storage
        .read({ kind: 'list-deleting', limit: 64, exclude: this.noRepositoryWorkspaces() })
        .catch(() => EMPTY_CHECKPOINT_ROWS)
      if (pending.length === 0) {
        return
      }
      const bySession = new Map<string, RewindCheckpointRow[]>()
      for (const row of pending) {
        const wsKey = workspaceLockKey(row.cwd, row.wslDistro)
        if (this.isBackedOff(row.sessionId) || this.isBackedOff(wsKey)) {
          continue
        }
        const list = bySession.get(row.sessionId) ?? []
        list.push(row)
        bySession.set(row.sessionId, list)
      }
      // Retry ONLY the exact pending deleting rows; never sweep the session namespace here so ready checkpoints stay intact.
      for (const [sessionId, rows] of bySession) {
        await this.deleteGroupedRefsAndRows(sessionId, rows, { onlyDeleting: true })
      }
    } finally {
      this.drainingDeleting = false
    }
  }

  async pruneAfterRewind(sessionId: string, removedItemIds: readonly string[]): Promise<void> {
    if (this.storage.readOnly || this.storage.isClosed || removedItemIds.length === 0) {
      return
    }
    const rows = await this.storage
      .read({ kind: 'select-for-prune', sessionId, itemIds: removedItemIds })
      .catch(() => EMPTY_CHECKPOINT_ROWS)
    await this.deleteGroupedRefsAndRows(sessionId, rows)
  }

  async deleteSessionCheckpoints(sessionId: string): Promise<void> {
    if (this.storage.readOnly || this.storage.isClosed) {
      return
    }
    const rows = await this.storage
      .read({ kind: 'list-session', sessionId })
      .catch(() => EMPTY_CHECKPOINT_ROWS)
    const scopePrefix = checkpointScopeRefPrefix(sessionId)
    await this.deleteGroupedRefsAndRows(sessionId, rows, {
      removeScopeIndexes: [scopePrefix],
      sweepScopePrefix: scopePrefix
    })
  }

  async deleteGroupedRefsAndRows(
    sessionId: string,
    rows: readonly RewindCheckpointRow[],
    options: {
      removeScopeIndexes?: readonly string[]
      sweepScopePrefix?: string
      onlyDeleting?: boolean
    } = {}
  ): Promise<void> {
    const rowsByItemId = new Map(rows.map((row) => [row.itemId, row]))
    for (const group of groupCheckpointRefsByWorkspace(rows)) {
      const wsKey = workspaceLockKey(group.cwd, group.wslDistro)
      if ((this.noRepository.get(wsKey)?.until ?? 0) > this.now()) {
        await this.retainWithoutRepository(sessionId, group.itemIds, rowsByItemId)
        continue
      }
      if (this.isBackedOff(wsKey)) {
        await this.storage
          .write({
            kind: 'mark-deleting',
            sessionId,
            itemIds: group.itemIds,
            capturedAt: this.now(),
            ...(options.onlyDeleting ? { onlyDeleting: true } : {})
          })
          .catch(() => {})
        continue
      }
      let cleaned = false
      let noRepository = false
      let skippedBackoff = false
      let activeItemIds = group.itemIds
      const budget = combineCheckpointSignals(undefined, CLEANUP_TIMEOUT_MS)
      try {
        await this.workspaceLocks.run(
          group.cwd,
          group.wslDistro,
          async () => {
            if (this.isBackedOff(wsKey) || this.isBackedOff(sessionId)) {
              skippedBackoff = true
              return
            }
            let refsToDelete = group.refs
            if (options.onlyDeleting) {
              // Revalidate under the workspace lock; if revalidation fails, abort delete rather than trusting stale IDs.
              const stillDeleting = await this.storage.read({
                kind: 'filter-deleting',
                sessionId,
                itemIds: group.itemIds
              })
              activeItemIds = stillDeleting
              refsToDelete = stillDeleting
                .map((itemId) => rowsByItemId.get(itemId))
                .filter((row): row is RewindCheckpointRow =>
                  Boolean(row && row.status !== 'missing')
                )
                .map((row) => row.checkpointRef)
            }
            // Ref ownership is unknown without a repo, so keep the rows instead of failing Git on every pass.
            if (refsToDelete.length > 0 && (await isOutsideLocalGitRepository(group))) {
              noRepository = true
              return
            }
            if (refsToDelete.length > 0 || options.sweepScopePrefix) {
              await deleteGitCheckpointRefs(
                {
                  cwd: group.cwd,
                  wslDistro: group.wslDistro,
                  signal: budget.signal,
                  timeoutMs: CLEANUP_TIMEOUT_MS
                },
                refsToDelete,
                {
                  removeScopeIndexes: options.removeScopeIndexes,
                  sweepScopePrefix: options.sweepScopePrefix,
                  gitCommonDir: group.gitCommonDir
                }
              )
            }
            cleaned = true
          },
          budget.signal
        )
      } catch (error) {
        this.logger.warn('deleting rewind checkpoint refs failed; retaining cleanup debt', {
          scope: 'rewind-checkpoint-cleanup',
          sessionId,
          cwd: group.cwd,
          error
        })
      } finally {
        budget.cleanup()
      }
      if (noRepository) {
        this.noteNoRepository(wsKey, group.cwd, group.wslDistro)
        await this.retainWithoutRepository(sessionId, group.itemIds, rowsByItemId)
        continue
      }
      if (cleaned) {
        this.retryAfter.delete(sessionId)
        this.retryAfter.delete(wsKey)
        if (activeItemIds.length > 0) {
          await this.storage
            .write({
              kind: 'delete-exact',
              sessionId,
              itemIds: activeItemIds,
              ...(options.onlyDeleting ? { onlyDeleting: true } : {})
            })
            .catch(() => {})
        }
      } else {
        if (!skippedBackoff) {
          this.noteRetryBackoff(sessionId)
          this.noteRetryBackoff(wsKey)
        }
        // Push failing/skipped rows to the back of the queue without demoting newly recaptured rows.
        await this.storage
          .write({
            kind: 'mark-deleting',
            sessionId,
            itemIds: activeItemIds,
            capturedAt: this.now(),
            ...(options.onlyDeleting ? { onlyDeleting: true } : {})
          })
          .catch(() => {})
      }
    }
  }
}
