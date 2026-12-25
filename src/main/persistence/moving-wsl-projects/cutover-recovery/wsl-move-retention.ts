/**
 * Retain and reconcile for WSL moves, extending what
 * `reconcileManagedOrcadSshTargets` does for SSH hosts:
 * - Retain: a move whose desktop rewrite finished (`client-rewritten`) marks its source rows, makes
 *   the marks durable, and only then becomes `retained`. Nothing is deleted.
 * - Reconcile, on start and after every journal change: put back marks an older build stripped,
 *   flag rows whose identity it changed (a later move offers them; none runs on its own), and drop
 *   marks no committed move explains, such as after "Use on this computer again".
 * - Purge (rollout-gated): a retained row its host holds leaves after the grace.
 */
import type { StorePartsPick } from '../../loading-store/store-parts'
import { wslHostsServing } from '../../../wsl/host-lifecycle/wsl-host-gate'
import type { Store } from '../../loading-store/store'
import {
  listWslMoveCutoverChain,
  onWslMoveJournalChange,
  scanWslMoveCutovers,
  writeWslMoveCutover
} from './wsl-move-cutover-journal'
import { planWslMoveRetainedMarks, type WslMoveRowRef } from './wsl-move-retained-source'
import { userDataKey } from '../quiescence/wsl-move-scope-guard'
import {
  runWslMovedRowPurgePass,
  type WslMovedRowPurgeStore
} from './wsl-move-moved-row-purge-pass'
import { errorMessage } from '../../../../shared/errors/error-message'

// Bounded like a desktop rewrite store: a busy profile must not hold every later pass.
export const WSL_MOVE_RETENTION_FLUSH_TIMEOUT_MS = 30_000

export type WslMoveRetentionStore = Pick<
  Store,
  'getRepos' | 'getFolderWorkspaces' | 'flushPendingOrThrowAsync'
> &
  StorePartsPick<{ projects: 'setWslMoveRetainedMarks' }> &
  WslMovedRowPurgeStore

export type WslMoveRetentionOptions = {
  userDataPath: string
  store: WslMoveRetentionStore
  flushTimeoutMs?: number
  now?: () => Date
  warn?: (message: string) => void
}

export type WslMoveRetentionReport = {
  /** Moves this pass advanced to `retained`. */
  retainedMigrationIds: string[]
  /** Rows whose mark this pass wrote or removed. */
  rewrittenMarks: number
  /** Retained rows an older build changed; a later move of the distro can take the changes. */
  changed: WslMoveRowRef[]
  /** Retained rows this pass purged. */
  purged: WslMoveRowRef[]
}

async function runPass(options: WslMoveRetentionOptions): Promise<WslMoveRetentionReport | null> {
  const { userDataPath, store } = options
  const warn = options.warn ?? ((message: string) => console.warn(message))
  const now = (options.now ?? (() => new Date()))().toISOString()
  let chains: ReturnType<typeof listWslMoveCutoverChain>[]
  try {
    const keys = new Set(scanWslMoveCutovers(userDataPath).map((cutover) => cutover.journalKey))
    chains = [...keys].map((key) => listWslMoveCutoverChain(userDataPath, key))
  } catch (error) {
    // Unreadable: no mark is added or removed, since none can be explained.
    warn(
      `[wsl-move] Could not read the move journal to reconcile retained rows: ${errorMessage(error)}`
    )
    return null
  }
  const retaining = new Set(
    chains
      .flat()
      .flatMap((cutover) => (cutover.phase === 'client-rewritten' ? [cutover.migrationId] : []))
  )
  const plan = planWslMoveRetainedMarks({
    chains,
    retaining,
    repos: store.getRepos(),
    folderWorkspaces: store.getFolderWorkspaces(),
    now
  })
  const rewrittenMarks = store.parts.projects.setWslMoveRetainedMarks(plan.marks)
  // Also when retaining with nothing new: an earlier pass's marks may be only in memory.
  if (rewrittenMarks > 0 || retaining.size > 0) {
    // The marks' own generation must land; later unrelated writes need not.
    await store.flushPendingOrThrowAsync({
      drainToStableGeneration: false,
      signal: AbortSignal.timeout(options.flushTimeoutMs ?? WSL_MOVE_RETENTION_FLUSH_TIMEOUT_MS)
    })
  }
  const retainedMigrationIds: string[] = []
  for (const migrationId of retaining) {
    // Fresh from disk: "Use on this computer again" may have dropped it while the marks flushed.
    const current = scanWslMoveCutovers(userDataPath).find(
      (cutover) => cutover.migrationId === migrationId
    )
    if (current?.phase !== 'client-rewritten') {
      continue
    }
    writeWslMoveCutover(userDataPath, {
      ...structuredClone(current),
      phase: 'retained',
      updatedAt: now
    })
    retainedMigrationIds.push(migrationId)
  }
  // After the marks are durable: the purge reads them to find each row's owning move.
  const purged = await runWslMovedRowPurgePass({
    userDataPath,
    store,
    flushTimeoutMs: options.flushTimeoutMs ?? WSL_MOVE_RETENTION_FLUSH_TIMEOUT_MS,
    now: options.now ?? (() => new Date())
  })
  return { retainedMigrationIds, rewrittenMarks, changed: plan.changed, purged }
}

let passQueue: Promise<unknown> = Promise.resolve()

/** Never throws; serialized, and a no-op with the internal WSL hosts gate closed. */
export function runWslMoveRetentionPass(
  options: WslMoveRetentionOptions
): Promise<WslMoveRetentionReport | null> {
  if (!wslHostsServing()) {
    return Promise.resolve(null)
  }
  const next = passQueue.then(() =>
    runPass(options).catch((error: unknown) => {
      // Marks are idempotent and a move becomes `retained` only after its marks are durable.
      ;(options.warn ?? console.warn)(
        `[wsl-move] Retaining moved projects paused: ${errorMessage(error)}`
      )
      return null
    })
  )
  passQueue = next
  return next
}

/** Startup: one pass now, then one after each journal change (coalesced). Returns the stop. */
export function installWslMoveRetention(options: WslMoveRetentionOptions): () => void {
  let queued = false
  const schedule = (): void => {
    if (queued) {
      return
    }
    queued = true
    void passQueue.then(() => {
      queued = false
      return runWslMoveRetentionPass(options)
    })
  }
  schedule()
  return onWslMoveJournalChange((changedPath) => {
    if (userDataKey(changedPath) === userDataKey(options.userDataPath)) {
      schedule()
    }
  })
}
