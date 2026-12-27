/** What a pass needs to run one rewrite step and record it in the move's journal. */
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  wslMoveRewriteDrives,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  listWslMoveCutovers,
  writeWslMoveCutover
} from '../cutover-recovery/wsl-move-cutover-journal'
import {
  wslMoveUnflushedSeeds,
  type WslMoveDesktopRewriteContext
} from './wsl-move-desktop-rewrite-stores'
import { createUncToLinuxPathRewriter } from '../manifest-scope/wsl-move-path-rewriter'
import { wslMoveScopeRootPaths } from '../manifest-scope/wsl-move-scope-roots'

// One hung store would stall every serialized pass.
export const WSL_MOVE_REWRITE_STORE_TIMEOUT_MS = 30_000

let keepSavedText: (cutover: WslMoveCutover) => void = () => {}

/** Called with the windows' last save in the store and still held, so its text reaches the host too. */
export function setWslMoveSavedTextKeeper(keep: (cutover: WslMoveCutover) => void): void {
  keepSavedText = keep
}

export function keepSavedTextIfPossible(cutover: WslMoveCutover): void {
  try {
    keepSavedText(cutover)
  } catch (error) {
    // The windows read the store once more after the rewrite, so this is no reason to stop it.
    console.warn('[wsl-move] Could not keep the last unsaved text:', errorMessage(error))
  }
}

export type WslMoveDesktopRewritePassOptions = {
  userDataPath: string
  /** Only this host's moves; every host's when absent. */
  environmentId?: string
  /** Applied separately to run and flush; defaults to WSL_MOVE_REWRITE_STORE_TIMEOUT_MS. */
  storeTimeoutMs?: number
  warn?: (message: string) => void
}

/** What each store is handed for a committed move; the re-apply after a stale window builds the same. */
export function wslMoveDesktopRewriteContext(
  userDataPath: string,
  cutover: Readonly<WslMoveCutover>
): WslMoveDesktopRewriteContext {
  const unflushed = wslMoveUnflushedSeeds.get(cutover.migrationId)
  return {
    cutover: unflushed
      ? {
          ...cutover,
          seededHostWorkspaceIds: [...(cutover.seededHostWorkspaceIds ?? []), ...unflushed]
        }
      : cutover,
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

/** For a run whose flush comes later: a crash before it must seed again, a closed tab must not. */
export function rememberUnflushedSeeds(migrationId: string, workspaceIds: readonly string[]): void {
  const before = wslMoveUnflushedSeeds.get(migrationId) ?? []
  wslMoveUnflushedSeeds.set(migrationId, [...before, ...workspaceIds])
}

/** Only once a profile flush that began after them resolved. */
export function recordFlushedSeeds(userDataPath: string, migrationId: string): void {
  const workspaceIds = wslMoveUnflushedSeeds.get(migrationId)
  if (workspaceIds) {
    recordSeededHostWorkspaces(userDataPath, migrationId, workspaceIds)
    wslMoveUnflushedSeeds.delete(migrationId)
  }
}

/** Read the current ledger so concurrent acknowledgements cannot be overwritten. */
export function readCommittedCutover(
  userDataPath: string,
  migrationId: string
): WslMoveCutover | null {
  const cutover = listWslMoveCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  return cutover?.phase === 'destination-committed' ? cutover : null
}

export function appendLedgerEntry(
  userDataPath: string,
  cutover: WslMoveCutover,
  storeId: string
): void {
  writeWslMoveCutover(userDataPath, {
    ...cutover,
    rewrittenStores: [...cutover.rewrittenStores, storeId],
    updatedAt: new Date().toISOString()
  })
}

/** Ignore late results after timeout; never record them. */
export async function withStoreTimeout(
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

/** Only once the store's flush resolved. */
export function recordStoreRewritten(
  userDataPath: string,
  migrationId: string,
  storeId: string
): void {
  const current = readCommittedCutover(userDataPath, migrationId)
  if (!current) {
    throw new Error('wsl_move_record_missing')
  }
  if (!current.rewrittenStores.includes(storeId)) {
    appendLedgerEntry(userDataPath, current, storeId)
  }
}

export const storeTimeoutOf = ({ storeTimeoutMs }: WslMoveDesktopRewritePassOptions): number =>
  storeTimeoutMs ?? WSL_MOVE_REWRITE_STORE_TIMEOUT_MS
