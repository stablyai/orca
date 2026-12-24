// Cache journal fences before handlers run and follow every write; exit proof catches already-admitted spawns.
import { resolve } from 'node:path'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isPassiveWorkspaceUpdate,
  type WslMoveProjectUpdate
} from './wsl-move-passive-workspace-update'
import { mayBeInWsl } from './wsl-move-unread-journal-folders'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  onWslMoveJournalChange,
  readableWslMoveCutovers
} from '../cutover-recovery/wsl-move-cutover-journal'
import { knownWslMovedProject } from '../desktop-state/wsl-moved-chat-record-memory'
import { onWslDriveUncConversionJournalChange } from '../../../wsl/filesystem/wsl-drive-unc-conversion-journal'
import {
  resolveWslMoveFence,
  wslMoveFenceFromCutovers,
  type WslMoveFenceState
} from './wsl-move-fence'
import { comparableWslPath, isAtOrUnder } from '../manifest-scope/wsl-move-comparable-path'

export type WslMoveProjectRef = { repoId: string } | { folderWorkspaceId: string }

export class WslMoveProjectFencedError extends Error {
  readonly code = 'wsl_move_in_progress'
  /** `hostDistro`: the move already committed, so the host, not a retry, is the way forward. */
  constructor(hostDistro?: string | null) {
    super(
      hostDistro
        ? `This project now runs on its ${hostDistro} WSL host. Open it from that host instead.`
        : 'This project is moving to its WSL host. Try again when the move finishes.'
    )
    this.name = 'WslMoveProjectFencedError'
  }
}

/** Project paths are needed only when journal state is unreadable. */
export type WslMoveProjectStore = {
  getRepo: (repoId: string) => { path: string } | undefined
  // RuntimeStore exposes only the list.
  getFolderWorkspace?: (folderWorkspaceId: string) => { folderPath: string } | undefined
  getFolderWorkspaces?: () => readonly { id: string; folderPath: string }[]
}

/** Fail closed on unreadable journals: fence WSL projects without hiding source rows. */
type FenceView =
  | { readable: true; state: WslMoveFenceState }
  /** `partial`: only the moves that still read. It proves nothing about any other project. */
  | { readable: false; partial: WslMoveFenceState }

let loaded: { userDataKey: string; view: FenceView } | null = null
let fenceVersion = 0

// app.setName can change casing without changing the Windows directory.
export function userDataKey(userDataPath: string): string {
  const resolved = resolve(userDataPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}
let stopFollowing: (() => void) | null = null

/** Load before registering handlers or allowing moves. */
export function loadWslMoveFence(userDataPath: string): void {
  loaded = { userDataKey: userDataKey(userDataPath), view: readFence(userDataPath) }
  fenceVersion += 1
  if (!stopFollowing) {
    const follow = (changedPath: string): void => {
      if (loaded?.userDataKey === userDataKey(changedPath)) {
        loaded.view = readFence(changedPath)
        fenceVersion += 1
      }
    }
    const stops = [onWslMoveJournalChange(follow), onWslDriveUncConversionJournalChange(follow)]
    stopFollowing = () => stops.forEach((stop) => stop())
  }
}

export function isWslMoveFenceLoaded(): boolean {
  return loaded !== null
}

/** False before the load or while the journal is unreadable: no row's move state is known then. */
export function isWslMoveFenceReadable(): boolean {
  return loaded?.view.readable === true
}

/** Monotonic version incremented on every WSL move fence load or journal change. */
export function wslMoveFenceVersion(): number {
  return fenceVersion
}

function readFence(userDataPath: string): FenceView {
  try {
    return { readable: true, state: resolveWslMoveFence(userDataPath) }
  } catch (error) {
    console.warn(
      '[wsl-move] Journal unreadable; keeping WSL projects read-only and moved sessions frozen:',
      error
    )
    return {
      readable: false,
      partial: wslMoveFenceFromCutovers(readableWslMoveCutovers(userDataPath))
    }
  }
}

export function wslMoveProjectRefForWorkspace(workspaceId: string): WslMoveProjectRef | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return { folderWorkspaceId: scope.folderWorkspaceId }
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return repoId && repoId !== worktreeId ? { repoId } : null
}

function inScope(scope: WslMoveFenceState['fenced'], ref: WslMoveProjectRef): boolean {
  return 'repoId' in ref
    ? scope.repoIds.has(ref.repoId)
    : scope.folderWorkspaceIds.has(ref.folderWorkspaceId)
}

function projectPath(store: WslMoveProjectStore, ref: WslMoveProjectRef): string | undefined {
  if ('repoId' in ref) {
    return store.getRepo(ref.repoId)?.path
  }
  const id = ref.folderWorkspaceId
  if (store.getFolderWorkspace) {
    return store.getFolderWorkspace(id)?.folderPath
  }
  return store.getFolderWorkspaces?.().find((folder) => folder.id === id)?.folderPath
}

/** Block moving/moved projects; unreadable journals require path evidence or conservatively block. */
export function isWslMoveProjectBlocked(
  store: WslMoveProjectStore | undefined,
  ref: WslMoveProjectRef | null
): boolean {
  return matchesFence(store, ref, true)
}

/** Already-owned projects are hidden rather than mid-move fenced. */
export function isWslMoveProjectFenced(
  store: WslMoveProjectStore | undefined,
  ref: WslMoveProjectRef | null
): boolean {
  return matchesFence(store, ref, false)
}

function matchesFence(
  store: WslMoveProjectStore | undefined,
  ref: WslMoveProjectRef | null,
  includeHidden: boolean
): boolean {
  const fence = loaded?.view
  if (!ref || !fence) {
    return false
  }
  if (fence.readable) {
    return inScope(fence.state.fenced, ref) || (includeHidden && inScope(fence.state.hidden, ref))
  }
  return !store || mayBeInWsl(projectPath(store, ref) ?? '')
}

export function assertWslMoveProjectWritable(
  store: WslMoveProjectStore | undefined,
  ref: WslMoveProjectRef | null
): void {
  if (isWslMoveProjectBlocked(store, ref)) {
    throw new WslMoveProjectFencedError(wslMoveHostDistro(ref))
  }
}

/** Only local projects move; same-ID remote projects are independent. */
export function isWslMoveSourceHost(hostId: string | null | undefined): boolean {
  return !hostId || hostId === LOCAL_EXECUTION_HOST_ID
}

export function assertWslMoveRepoWritable(
  store: WslMoveProjectStore | undefined,
  repo: { id: string; connectionId?: string | null; executionHostId?: string | null }
): void {
  if (isWslMoveSourceHost(getRepoExecutionHostId(repo))) {
    assertWslMoveProjectWritable(store, { repoId: repo.id })
  }
}

/** Freeze shared projects only mid-move; already-owned repos must not freeze project settings forever. */
export function assertWslMoveReposWritable(
  store: WslMoveProjectStore | undefined,
  repoIds: readonly string[]
): void {
  if (repoIds.some((repoId) => isWslMoveProjectFenced(store, { repoId }))) {
    throw new WslMoveProjectFencedError()
  }
}

/** Drop passive updates quietly; refuse user edits to blocked projects. */
export function shouldDropWslMoveProjectUpdate(
  store: WslMoveProjectStore | undefined,
  ref: WslMoveProjectRef | null,
  updates: WslMoveProjectUpdate
): boolean {
  if (!isWslMoveProjectBlocked(store, ref)) {
    return false
  }
  if (!isPassiveWorkspaceUpdate(updates)) {
    throw new WslMoveProjectFencedError(wslMoveHostDistro(ref))
  }
  return true
}

export function isWslMoveWorkspaceBlocked(
  store: WslMoveProjectStore | undefined,
  workspaceId: string | null | undefined
): boolean {
  return !!workspaceId && isWslMoveProjectBlocked(store, wslMoveProjectRefForWorkspace(workspaceId))
}

/**
 * Whether a new terminal's folder is one a move is taking, whatever workspace it names. A
 * Linux-spelled folder names no distro, so it matches any moving distro. An unreadable journal may
 * hide a committed move, so it fences every Windows-spelled folder that may be in WSL.
 */
export function isWslMoveCwdFenced(cwd: string): boolean {
  const fence = loaded?.view
  if (!fence) {
    return false
  }
  if (!fence.readable) {
    return mayBeInWsl(cwd)
  }
  return fence.state.fencedRoots.some(({ distro, roots, mappedDrives }) => {
    const path = comparableWslPath(cwd, distro, mappedDrives)
    return path !== null && roots.some((root) => isAtOrUnder(path, root))
  })
}

export function isWslMoveProjectSessionFrozen(ref: WslMoveProjectRef | null): boolean {
  const fence = loaded?.view
  if (!ref || !fence) {
    return false
  }
  return fence.readable
    ? inScope(fence.state.sessionFrozen, ref)
    : inScope(fence.partial.sessionFrozen, ref) || knownWslMovedProject(ref) !== undefined
}

/** With the journal unreadable: a project a move that still reads, or the record, says a host owns. */
export function isWslMoveWorkspaceStillKnownMoved(workspaceId: string): boolean {
  const fence = loaded?.view
  const ref = wslMoveProjectRefForWorkspace(workspaceId)
  return (
    !!ref &&
    !!fence &&
    !fence.readable &&
    (inScope(fence.partial.hidden, ref) || knownWslMovedProject(ref) !== undefined)
  )
}

export function isWslMoveWorkspaceSessionFrozen(workspaceId: string): boolean {
  return isWslMoveProjectSessionFrozen(wslMoveProjectRefForWorkspace(workspaceId))
}

/** True while the journal is unreadable: a write may then keep rows it did not name. */
export function hasWslMoveFrozenSessions(): boolean {
  const fence = loaded?.view
  if (!fence?.readable) {
    return fence !== undefined
  }
  const { sessionFrozen } = fence.state
  return sessionFrozen.repoIds.size > 0 || sessionFrozen.folderWorkspaceIds.size > 0
}

export function assertWslMoveWorkspaceWritable(
  store: WslMoveProjectStore | undefined,
  workspaceId: string | null | undefined
): void {
  const ref = workspaceId ? wslMoveProjectRefForWorkspace(workspaceId) : null
  if (isWslMoveProjectBlocked(store, ref)) {
    throw new WslMoveProjectFencedError(wslMoveHostDistro(ref))
  }
}

type HostedRow = { connectionId?: string | null; executionHostId?: string | null }

/** Hide retained local rows for downgrade; same-ID destination-host rows must remain visible. */
export function withoutWslMovedRepos<T extends HostedRow & { id: string }>(repos: T[]): T[] {
  return withoutHidden(repos, (repo) => ({ repoId: repo.id }))
}

export function withoutWslMovedFolderWorkspaces<T extends HostedRow & { id: string }>(
  folderWorkspaces: T[]
): T[] {
  return withoutHidden(folderWorkspaces, (folder) => ({ folderWorkspaceId: folder.id }))
}

/** Whether a committed move hides any retained local row; a cheap check before reading the catalog. */
export function hasWslMoveHiddenRows(): boolean {
  const fence = loaded?.view
  if (!fence?.readable) {
    return false
  }
  const { hidden } = fence.state
  return hidden.repoIds.size > 0 || hidden.folderWorkspaceIds.size > 0
}

function withoutHidden<T extends HostedRow>(rows: T[], toRef: (row: T) => WslMoveProjectRef): T[] {
  const fence = loaded?.view
  if (rows.length === 0 || !fence?.readable || !hasWslMoveHiddenRows()) {
    return rows
  }
  const { hidden } = fence.state
  return rows.filter((row) => !isLocalWslMoveRow(row) || !inScope(hidden, toRef(row)))
}

/** The distro whose WSL host owns the project, once a move committed it; null otherwise. */
export function wslMoveHostDistro(ref: WslMoveProjectRef | null): string | null {
  const fence = loaded?.view
  if (!ref || !fence?.readable) {
    return null
  }
  const { hostDistro } = fence.state
  return (
    ('repoId' in ref
      ? hostDistro.repoIds.get(ref.repoId)
      : hostDistro.folderWorkspaceIds.get(ref.folderWorkspaceId)) ?? null
  )
}

/** What the committed moves hold; null before the load or while the journal is unreadable. */
export function readableWslMoveFence(): WslMoveFenceState | null {
  return loaded?.view.readable ? loaded.view.state : null
}

export function isWslMoveWorkspaceHostOwned(workspaceId: string): boolean {
  return wslMoveHostDistro(wslMoveProjectRefForWorkspace(workspaceId)) !== null
}

/** A retained local row of a project a committed move gave to its WSL host; its Git runs there. */
export function isWslMoveRepoHostOwned(repo: HostedRow & { id: string }): boolean {
  return isLocalWslMoveRow(repo) && wslMoveHostDistro({ repoId: repo.id }) !== null
}

export function isLocalWslMoveRow(row: HostedRow): boolean {
  return !row.connectionId && isWslMoveSourceHost(row.executionHostId)
}
