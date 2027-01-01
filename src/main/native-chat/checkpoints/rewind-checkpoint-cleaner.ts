import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isNotGitRepositoryError } from '../../git/worktrees/worktree-operation-options'
import { withWslStopTripwire } from '../../wsl/filesystem/wsl-stop-tripwire-scope'
import { wslStopTripwireForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslBridgeOfflineDistroOfPath } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  isAbsentLocalCleanupWorkspace,
  isOutsideLocalGitRepository
} from './git/git-checkpoint-cleanup'
import { checkpointCleanupDistroState } from './git/git-checkpoint-cleanup-distro'
import { deleteGitCheckpointRefs } from './git/git-checkpoint-restore'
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
import { withCheckpointGitCause } from './rewind-checkpoint-git-cause'
import type { RewindCheckpointRow, RewindCheckpointStorage } from './rewind-checkpoint-storage'

const EMPTY_CHECKPOINT_ROWS: RewindCheckpointRow[] = []
const RETRY_BACKOFF_MS = 60_000
const MAX_RETRY_BACKOFF_ENTRIES = 1_024
const DRAIN_ROW_LIMIT = 64

/** Coalesced, durable ref/metadata cleanup that keeps cleanup debt in SQLite whenever Git deletion fails. */
export class RewindCheckpointCleaner {
  private readonly pendingPrunes = new Set<string>()
  private readonly retryAfter = new Map<string, number>()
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

  /** Without a repo, drop ref-less `missing` rows and requeue the rest as `deleting` debt behind newer debt. */
  private async retainWithoutRepository(
    sessionId: string,
    itemIds: readonly string[],
    rowsByItemId: ReadonlyMap<string, RewindCheckpointRow>,
    onlyDeleting: boolean
  ): Promise<void> {
    const isRefless = (itemId: string) => rowsByItemId.get(itemId)?.status === 'missing'
    const refless = itemIds.filter(isRefless)
    const kept = itemIds.filter((itemId) => !isRefless(itemId))
    if (refless.length > 0) {
      await this.storage
        .write({ kind: 'delete-exact', sessionId, itemIds: refless })
        .catch(() => {})
    }
    if (kept.length > 0) {
      await this.storage
        .write({
          kind: 'mark-deleting',
          sessionId,
          itemIds: kept,
          capturedAt: this.now(),
          ...(onlyDeleting ? { onlyDeleting: true } : {})
        })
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
      .finally(() => this.pendingPrunes.delete(sessionId))
  }

  async drainDeletingCheckpoints(): Promise<void> {
    if (this.storage.readOnly || this.storage.isClosed || this.drainingDeleting) {
      return
    }
    this.drainingDeleting = true
    try {
      const pending = await this.storage
        .read({ kind: 'list-deleting', limit: DRAIN_ROW_LIMIT })
        .catch(() => EMPTY_CHECKPOINT_ROWS)
      if (pending.length === 0) {
        return
      }
      const bySession = new Map<string, RewindCheckpointRow[]>()
      const offline: RewindCheckpointRow[] = []
      for (const row of pending) {
        // Offline for the chat this runs for, but maybe not for the row's own: no backoff, or its delete waits.
        if (wslBridgeOfflineDistroOfPath(row.cwd)) {
          offline.push(row)
          continue
        }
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
      if (pending.length === DRAIN_ROW_LIMIT) {
        await this.requeueDeleting(offline)
      }
    } finally {
      this.drainingDeleting = false
    }
  }

  /** Behind newer debt, so skipped rows never fill every drain. */
  private async requeueDeleting(rows: readonly RewindCheckpointRow[]): Promise<void> {
    for (const [sessionId, own] of Map.groupBy(rows, (row) => row.sessionId)) {
      await this.storage
        .write({
          kind: 'mark-deleting',
          sessionId,
          itemIds: own.map((row) => row.itemId),
          capturedAt: this.now(),
          onlyDeleting: true
        })
        .catch(() => {})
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

  async deleteSessionCheckpoints(sessionId: string, onLocked?: () => Promise<void>): Promise<void> {
    if (this.storage.readOnly || this.storage.isClosed) {
      return
    }
    const rows = await this.storage
      .read({ kind: 'list-session', sessionId })
      .catch(() => EMPTY_CHECKPOINT_ROWS)
    const scopePrefix = checkpointScopeRefPrefix(sessionId)
    await this.deleteGroupedRefsAndRows(sessionId, rows, {
      removeScopeIndexes: [scopePrefix],
      sweepScopePrefix: scopePrefix,
      onLocked
    })
  }

  deleteGroupedRefsAndRows(
    sessionId: string,
    rows: readonly RewindCheckpointRow[],
    options: {
      removeScopeIndexes?: readonly string[]
      sweepScopePrefix?: string
      onlyDeleting?: boolean
      onLocked?: () => Promise<void>
    } = {}
  ): Promise<void> {
    return withCheckpointGitCause('checkpoint-cleanup', () =>
      this.deleteGroupedRefsAndRowsInner(sessionId, rows, options)
    )
  }

  private async deleteGroupedRefsAndRowsInner(
    sessionId: string,
    rows: readonly RewindCheckpointRow[],
    options: {
      removeScopeIndexes?: readonly string[]
      sweepScopePrefix?: string
      onlyDeleting?: boolean
      onLocked?: () => Promise<void>
    }
  ): Promise<void> {
    const rowsByItemId = new Map(rows.map((row) => [row.itemId, row]))
    for (const group of groupCheckpointRefsByWorkspace(rows)) {
      const wsKey = workspaceLockKey(group.cwd, group.wslDistro)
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
      // Kept for a later pass without a backoff, so it runs as soon as it can.
      let postponed = false
      let activeItemIds = group.itemIds
      const budget = combineCheckpointSignals(undefined, CLEANUP_TIMEOUT_MS)
      const distroReady = async (): Promise<boolean> => {
        const distroState = await checkpointCleanupDistroState(group)
        postponed = distroState === 'waiting'
        cleaned = distroState === 'gone'
        return distroState === 'ready'
      }
      const cleanUnderLock = () =>
        this.workspaceLocks.run(
          group.cwd,
          group.wslDistro,
          async () => {
            if (this.isBackedOff(wsKey) || this.isBackedOff(sessionId)) {
              postponed = true
              return
            }
            await waitForPromiseWithSignal(Promise.resolve(options.onLocked?.()), budget.signal)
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
            if (refsToDelete.length > 0 || options.sweepScopePrefix) {
              // Asked again: the distro may have stopped while this waited for the lock.
              const unlessStopped = wslStopTripwireForPath(group.cwd, group.wslDistro)
              if (!(await distroReady())) {
                return
              }
              if (await isOutsideLocalGitRepository(group)) {
                if (refsToDelete.length > 0) {
                  // Ref ownership is unknown without a repo, so keep the rows instead of failing Git on every pass.
                  noRepository = true
                  return
                }
                // Only ref-less `missing` rows exist and there is no repo to sweep; skip Git and drop them.
                cleaned = true
                return
              }
              const removeRefs = () =>
                deleteGitCheckpointRefs(
                  {
                    cwd: group.cwd,
                    wslDistro: group.wslDistro,
                    signal: budget.signal,
                    timeoutMs: CLEANUP_TIMEOUT_MS,
                    admissionTier: 'background'
                  },
                  refsToDelete,
                  {
                    removeScopeIndexes: options.removeScopeIndexes,
                    sweepScopePrefix: options.sweepScopePrefix,
                    gitCommonDir: group.gitCommonDir
                  }
                )
              await withWslStopTripwire(unlessStopped, removeRefs)
              // A stop during the submodule pass is swallowed there, and leaves their refs behind.
              unlessStopped()
            }
            cleaned = true
          },
          budget.signal
        )
      try {
        // Before the lock, which opens the folder: on a mapped drive that starts the distro.
        await ((await distroReady())
          ? cleanUnderLock()
          : waitForPromiseWithSignal(Promise.resolve(options.onLocked?.()), budget.signal))
      } catch (error) {
        if (isNotGitRepositoryError(error) && (await isOutsideLocalGitRepository(group))) {
          noRepository = true
        } else if (isDefinitiveAbsence(error) && (await isAbsentLocalCleanupWorkspace(group))) {
          cleaned = true
        } else {
          this.logger.warn('deleting rewind checkpoint refs failed; retaining cleanup debt', {
            scope: 'rewind-checkpoint-cleanup',
            sessionId,
            cwd: group.cwd,
            error
          })
        }
      } finally {
        budget.cleanup()
      }
      if (noRepository) {
        // Back off the folder as well, so other chats there skip the lock, probe and write until the retry.
        this.noteRetryBackoff(sessionId)
        this.noteRetryBackoff(wsKey)
        await this.retainWithoutRepository(
          sessionId,
          activeItemIds,
          rowsByItemId,
          options.onlyDeleting === true
        )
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
        if (!postponed) {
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
