// Persist each store before its ledger entry; restart retries only unrecorded rewrites.
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveCutoverScope,
  wslMoveRewriteDrives,
  type WslMoveCutover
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
  pendingWslMoveDesktopRewriteStores,
  type WslMoveDesktopRewriteContext
} from './wsl-move-desktop-rewrite-stores'
import { createUncToLinuxPathRewriter } from '../manifest-scope/wsl-move-path-rewriter'
import { wslMoveScopeRootPaths } from '../manifest-scope/wsl-move-scope-roots'
import {
  lockWslMoveWindows,
  reloadWslMoveWindowWithWritesHeld
} from '../quiescence/wsl-move-window-write-hold'

// One hung store would stall every serialized pass.
export const WSL_MOVE_REWRITE_STORE_TIMEOUT_MS = 30_000

let keepSavedText: (cutover: WslMoveCutover) => void = () => {}

/** Called with the windows' last save in the store and still held, so its text reaches the host too. */
export function setWslMoveSavedTextKeeper(keep: (cutover: WslMoveCutover) => void): void {
  keepSavedText = keep
}

export type WslMoveDesktopRewritePassOptions = {
  userDataPath: string
  /** Applied separately to run and flush; defaults to WSL_MOVE_REWRITE_STORE_TIMEOUT_MS. */
  storeTimeoutMs?: number
  warn?: (message: string) => void
}

/** What each store is handed for a committed move; the re-apply after a stale window builds the same. */
export function wslMoveDesktopRewriteContext(
  userDataPath: string,
  cutover: Readonly<WslMoveCutover>
): WslMoveDesktopRewriteContext {
  return {
    cutover,
    rewritePath: createUncToLinuxPathRewriter(
      cutover.manifest.source.distro,
      wslMoveRewriteDrives(cutover),
      {
        linuxRoots: wslMoveScopeRootPaths(cutover.manifest),
        unmovedPaths: cutover.unmovedWorktreePaths
      }
    ),
    destinationHostId: toRuntimeExecutionHostId(cutover.destinationEnvironmentId),
    recordSeededHostWorkspaceIds: (workspaceIds) =>
      recordSeededHostWorkspaces(userDataPath, cutover.migrationId, workspaceIds)
  }
}

/** Through the journal's compare-and-swap, like a ledger entry: the record only grows. */
function recordSeededHostWorkspaces(
  userDataPath: string,
  migrationId: string,
  workspaceIds: readonly string[]
): void {
  const current = readCommittedCutover(userDataPath, migrationId)
  if (!current) {
    throw new Error('wsl_move_record_missing')
  }
  const recorded = current.seededHostWorkspaceIds ?? []
  const added = workspaceIds.filter((id) => !recorded.includes(id))
  if (added.length === 0) {
    return
  }
  writeWslMoveCutover(userDataPath, {
    ...current,
    seededHostWorkspaceIds: [...recorded, ...added],
    updatedAt: new Date().toISOString()
  })
}

/** Read the current ledger so concurrent acknowledgements cannot be overwritten. */
function readCommittedCutover(userDataPath: string, migrationId: string): WslMoveCutover | null {
  const cutover = listWslMoveCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  return cutover?.phase === 'destination-committed' ? cutover : null
}

function appendLedgerEntry(userDataPath: string, cutover: WslMoveCutover, storeId: string): void {
  writeWslMoveCutover(userDataPath, {
    ...cutover,
    rewrittenStores: [...cutover.rewrittenStores, storeId],
    updatedAt: new Date().toISOString()
  })
}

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

/** Ignore late results after timeout; never record them. */
async function withStoreTimeout(
  step: () => Promise<void> | void,
  timeoutMs: number,
  label: string
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs)
  })
  try {
    await Promise.race([Promise.resolve().then(step), timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function rewriteMainStores(
  options: WslMoveDesktopRewritePassOptions,
  migrationId: string
): Promise<void> {
  const { userDataPath } = options
  const initial = readCommittedCutover(userDataPath, migrationId)
  if (!initial) {
    return
  }
  const pending = pendingWslMoveDesktopRewriteStores(initial.rewrittenStores)
  // Forward only: a window that does not answer has no newer text than it last saved.
  if (pending.some((store) => store.side === 'main' && store.windowState)) {
    if (!(await lockWslMoveWindows()).saved) {
      console.warn('[wsl-move] A window did not save before the desktop rewrite')
    }
    try {
      keepSavedText(initial)
    } catch (error) {
      // The windows read the store once more after the rewrite, so this is no reason to stop it.
      console.warn('[wsl-move] Could not keep the last unsaved text:', errorMessage(error))
    }
  }
  for (const store of pending) {
    if (store.side !== 'main') {
      continue
    }
    const before = readCommittedCutover(userDataPath, migrationId)
    if (!before || before.rewrittenStores.includes(store.id)) {
      continue
    }
    const timeoutMs = options.storeTimeoutMs ?? WSL_MOVE_REWRITE_STORE_TIMEOUT_MS
    await withStoreTimeout(
      () => store.run(wslMoveDesktopRewriteContext(userDataPath, before)),
      timeoutMs,
      `${store.id} run`
    )
    await withStoreTimeout(() => store.flush(), timeoutMs, `${store.id} flush`)
    const current = readCommittedCutover(userDataPath, migrationId)
    if (!current) {
      throw new Error('wsl_move_record_missing')
    }
    if (!current.rewrittenStores.includes(store.id)) {
      appendLedgerEntry(userDataPath, current, store.id)
    }
  }
  advanceWhenRewritten(userDataPath, migrationId)
}

async function runPass(options: WslMoveDesktopRewritePassOptions): Promise<void> {
  const warn = options.warn ?? ((message: string) => console.warn(message))
  let committed: string[]
  try {
    committed = listWslMoveCutovers(options.userDataPath)
      .filter((cutover) => cutover.phase === 'destination-committed')
      .map((cutover) => cutover.migrationId)
  } catch (error) {
    warn(
      `[wsl-move] Could not read the move journal for the desktop rewrite: ${errorMessage(error)}`
    )
    return
  }
  for (const migrationId of committed) {
    try {
      await rewriteMainStores(options, migrationId)
    } catch (error) {
      // Missing ledger entries make failed stores retry next pass.
      warn(`[wsl-move] Desktop rewrite of move ${migrationId} paused: ${errorMessage(error)}`)
    }
  }
  // A store that rewrote window-owned state held the window; it reads the result from disk now.
  reloadWslMoveWindowWithWritesHeld()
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
