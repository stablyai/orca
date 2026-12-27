// Persist each store before its ledger entry; restart retries only unrecorded rewrites.
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveCutoverScope,
  wslMoveRewriteDrives
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMovePendingRendererRewrite,
  WslMoveRecordStoreRewrittenRequest,
  WslMoveRecordStoreRewrittenResult
} from '../../../../shared/wsl-move/wsl-move-renderer-rewrite-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import { wslHostsServing } from '../../../wsl/host-lifecycle/wsl-host-gate'
import {
  listWslMoveCutovers,
  writeWslMoveCutover
} from '../cutover-recovery/wsl-move-cutover-journal'
import {
  isWslMoveDesktopRewriteRegistryComplete,
  listWslMoveDesktopRewriteStores,
  pendingWslMoveDesktopRewriteStores
} from './wsl-move-desktop-rewrite-stores'
import { wslMoveScopeRootPaths } from '../manifest-scope/wsl-move-scope-roots'
import {
  isWslMoveCommitReloadDue,
  lockWslMoveWindows,
  reloadWslMoveWindowWithWritesHeld
} from '../quiescence/wsl-move-window-write-hold'
import { rewriteWindowStateLate } from './wsl-move-late-rewrite'
import {
  appendLedgerEntry,
  keepSavedTextIfPossible,
  readCommittedCutover,
  recordStoreRewritten,
  storeTimeoutOf,
  withStoreTimeout,
  wslMoveDesktopRewriteContext,
  type WslMoveDesktopRewritePassOptions
} from './wsl-move-rewrite-step'

function advanceWhenRewritten(userDataPath: string, migrationId: string): void {
  // Advancing early would permanently skip stores not yet registered.
  if (!isWslMoveDesktopRewriteRegistryComplete()) {
    return
  }
  const cutover = readCommittedCutover(userDataPath, migrationId)
  if (!cutover || pendingWslMoveDesktopRewriteStores(cutover.rewrittenStores).length > 0) {
    return
  }
  writeWslMoveCutover(userDataPath, {
    ...cutover,
    phase: 'client-rewritten',
    updatedAt: new Date().toISOString()
  })
}

/** `followsCommit`: the windows were checked before the commit; otherwise their steps ran before. */
async function rewriteMainStores(
  options: WslMoveDesktopRewritePassOptions,
  migrationId: string,
  followsCommit: boolean
): Promise<void> {
  const { userDataPath } = options
  const initial = readCommittedCutover(userDataPath, migrationId)
  if (!initial) {
    return
  }
  const pending = pendingWslMoveDesktopRewriteStores(initial.rewrittenStores)
  // Forward only: a window that does not answer has no newer text than it last saved.
  if (followsCommit && pending.some((store) => store.side === 'main' && store.windowState)) {
    if (!(await lockWslMoveWindows()).saved) {
      console.warn('[wsl-move] A window did not save before the desktop rewrite')
    }
    keepSavedTextIfPossible(initial)
  }
  for (const store of pending) {
    if (store.side !== 'main' || (store.windowState && !followsCommit)) {
      continue
    }
    const before = readCommittedCutover(userDataPath, migrationId)
    if (!before || before.rewrittenStores.includes(store.id)) {
      continue
    }
    const timeoutMs = storeTimeoutOf(options)
    await withStoreTimeout(
      () => store.run(wslMoveDesktopRewriteContext(userDataPath, before)),
      timeoutMs,
      `${store.id} run`
    )
    await withStoreTimeout(() => store.flush(), timeoutMs, `${store.id} flush`)
    recordStoreRewritten(userDataPath, migrationId, store.id)
  }
  advanceWhenRewritten(userDataPath, migrationId)
}

async function runPass(options: WslMoveDesktopRewritePassOptions): Promise<void> {
  const warn = options.warn ?? ((message: string) => console.warn(message))
  let committed: string[]
  try {
    committed = listWslMoveCutovers(options.userDataPath)
      .filter(
        (cutover) =>
          cutover.phase === 'destination-committed' &&
          (options.environmentId === undefined ||
            cutover.destinationEnvironmentId === options.environmentId)
      )
      .map((cutover) => cutover.migrationId)
  } catch (error) {
    warn(
      `[wsl-move] Could not read the move journal for the desktop rewrite: ${errorMessage(error)}`
    )
    return
  }
  const followsCommit = isWslMoveCommitReloadDue(committed)
  if (!followsCommit) {
    await rewriteWindowStateLate(options, committed, warn).catch((error: unknown) =>
      warn(`[wsl-move] Desktop rewrite of the windows' state paused: ${errorMessage(error)}`)
    )
  }
  for (const migrationId of committed) {
    try {
      await rewriteMainStores(options, migrationId, followsCommit)
    } catch (error) {
      // Missing ledger entries make failed stores retry next pass.
      warn(`[wsl-move] Desktop rewrite of move ${migrationId} paused: ${errorMessage(error)}`)
    }
  }
  // A store that rewrote window-owned state held the window; it reads the result from disk now.
  if (followsCommit) {
    reloadWslMoveWindowWithWritesHeld()
  }
}

let passQueue: Promise<void> = Promise.resolve()

/** Serialize passes to prevent concurrent rewrites; failures are logged rather than thrown. */
export function runWslMoveDesktopRewritePass(
  options: WslMoveDesktopRewritePassOptions
): Promise<void> {
  const next = passQueue.then(() => runPass(options))
  passQueue = next
  return next
}

/** Deferred maintenance can race or outlive a failed startup import. */
export function runGatedWslMoveDesktopRewritePass(
  options: WslMoveDesktopRewritePassOptions
): Promise<void> {
  return wslHostsServing() && isWslMoveDesktopRewriteRegistryComplete()
    ? runWslMoveDesktopRewritePass(options)
    : Promise.resolve()
}

const COMMITTED_PHASE_INDEX = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/**
 * Every committed move, for the renderer to re-apply its stores (its storage flushes lazily), with
 * the renderer stores still to record while the move is in its rewrite phase. Empty with the gate
 * closed.
 */
export function listPendingWslMoveRendererRewrites(
  userDataPath: string
): WslMovePendingRendererRewrite[] {
  if (!wslHostsServing()) {
    return []
  }
  try {
    return listWslMoveCutovers(userDataPath).flatMap((cutover) => {
      if (WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) < COMMITTED_PHASE_INDEX) {
        return []
      }
      const storeIds =
        cutover.phase === 'destination-committed'
          ? pendingWslMoveDesktopRewriteStores(cutover.rewrittenStores)
              .filter((store) => store.side === 'renderer')
              .map((store) => store.id)
          : []
      const { source } = cutover.manifest
      const scope = wslMoveCutoverScope(cutover)
      const rewriteDrives = wslMoveRewriteDrives(cutover)
      return [
        {
          migrationId: cutover.migrationId,
          storeIds,
          destinationEnvironmentId: cutover.destinationEnvironmentId,
          destinationHostId: toRuntimeExecutionHostId(cutover.destinationEnvironmentId),
          distro: source.distro,
          scopeRepoIds: scope.repoIds,
          scopeFolderWorkspaceIds: scope.folderWorkspaceIds,
          scopeRootPaths: wslMoveScopeRootPaths(cutover.manifest),
          ...(rewriteDrives.length ? { mappedDrives: rewriteDrives } : {}),
          ...(cutover.unmovedWorktreePaths?.length
            ? { unmovedWorktreePaths: cutover.unmovedWorktreePaths }
            : {})
        }
      ]
    })
  } catch (error) {
    console.warn(`[wsl-move] Could not list pending renderer rewrites: ${errorMessage(error)}`)
    return []
  }
}

/** Record a durable renderer rewrite independently of main-store order. */
export function recordWslMoveRendererStoreRewritten(
  userDataPath: string,
  request: WslMoveRecordStoreRewrittenRequest,
  /** Asks for the renderer's storage on disk before the ledger entry. Best effort: it only schedules
   * the write, so the renderer re-applies its stores at every startup regardless. */
  flushRendererStorage: () => void = () => {}
): WslMoveRecordStoreRewrittenResult {
  if (!wslHostsServing()) {
    return { recorded: false, reason: 'gated-off' }
  }
  const store = listWslMoveDesktopRewriteStores().find((entry) => entry.id === request.storeId)
  if (!store) {
    return { recorded: false, reason: 'unknown-store' }
  }
  if (store.side !== 'renderer') {
    return { recorded: false, reason: 'not-renderer-store' }
  }
  try {
    const cutover = readCommittedCutover(userDataPath, request.migrationId)
    if (!cutover || cutover.rewrittenStores.includes(store.id)) {
      return { recorded: false, reason: 'not-pending' }
    }
    flushRendererStorage()
    appendLedgerEntry(userDataPath, cutover, store.id)
  } catch (error) {
    console.warn(`[wsl-move] Could not record a renderer rewrite: ${errorMessage(error)}`)
    return { recorded: false, reason: 'failed' }
  }
  try {
    advanceWhenRewritten(userDataPath, request.migrationId)
  } catch (error) {
    // The entry is durable; the next pass retries the advance.
    console.warn(`[wsl-move] Could not finish the desktop rewrite: ${errorMessage(error)}`)
  }
  return { recorded: true }
}
