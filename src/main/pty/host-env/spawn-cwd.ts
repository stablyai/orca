import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { resolveQualifiedFolderWorkspaceResult } from '#shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import path from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  resolveTerminalStartupCwdForWorkspace,
  type TerminalStartupCwdMissingDirFallback
} from '#shared/shell/launch/terminal-startup-cwd'
import {
  assertFolderWorkspacePathUsable,
  getFolderWorkspacePathStatus,
  getResolvedFolderWorkspacePathStatus
} from '../../project-groups/folder-workspace-path-status'
import {
  isWslMoveCwdFenced,
  isWslMoveWorkspaceBlocked,
  isWslMoveWorkspaceHostOwned,
  wslMoveHostDistro,
  wslMoveProjectRefForWorkspace,
  WslMoveProjectFencedError
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { endOfWslMoveHolding } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { isDaemonSessionProvenLive } from '../../runtime/terminal/stop/terminal-update-admission'
import { wslDistroHoldMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import {
  assertWslBridgePathOnline,
  blockedWslDistroForPath,
  runAsWslUserAct,
  wslDistroForPath,
  WslBridgeOfflineError
} from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  wslBridgeOfflineSubjectOfPath,
  type WslBridgeOfflineSubject
} from '../../wsl/host-lifecycle/wsl-bridge-offline'

/**
 * `live-session`: a move holds the workspace, but this start only attaches to a running session.
 * `elseRefuse`: the project is offline, so this start is refused if that session has ended.
 */
export type PtyStartAdmission = 'live-session' | { elseRefuse: WslBridgeOfflineError } | void

/** A move took the workspace after this start's first check, which must be asked again. */
export class PtyStartMetMoveError extends Error {
  constructor() {
    super('wsl_move_in_progress')
    this.name = 'PtyStartMetMoveError'
  }
}

/** Synchronous, so nothing can come between it and the shell's start. */
export function assertNoMoveMetPtyStart(
  store: Store | undefined,
  args: Parameters<typeof isPtyStartHeldByMove>[1],
  admission: PtyStartAdmission
): void {
  if (!args.connectionId && !admission && isPtyStartHeldByMove(store, args)) {
    throw new PtyStartMetMoveError()
  }
}

function isPtyStartHeldByMove(
  store: Store | undefined,
  args: { worktreeId?: string; cwd?: string; connectionId?: string | null }
): boolean {
  return (
    (!args.connectionId && !!args.cwd && isWslMoveCwdFenced(args.cwd)) ||
    isWslMoveWorkspaceBlocked(store, args.worktreeId && physicalWorkspaceOf(args.worktreeId))
  )
}

/**
 * A new PTY needs a workspace no WSL move is taking, and a folder that still exists. Reattaching to
 * a session the daemon still runs is not a new PTY: a reload mid-move must not orphan a live pane.
 * The requested folder counts too: a terminal from anywhere that starts inside a moving project
 * would outlive the move there (a floating terminal, a Windows project's WSL tab, `--cwd`).
 * While this app runs the move, a start waits for its end: undone, it opens here after all.
 */
export function assertWorkspaceAcceptsNewPty(
  store: Store | undefined,
  worktreeId: string | undefined,
  sessionId?: string,
  cwd?: string,
  passiveWslRestore?: boolean,
  connectionId?: string | null
): Promise<PtyStartAdmission> | void {
  // A teammate's own workspace runs in its Home's folder.
  worktreeId = worktreeId && physicalWorkspaceOf(worktreeId)
  const offline = connectionId ? null : wslBridgeOfflineSubjectOfPty(store, worktreeId, cwd)
  const refusal =
    offline && new WslBridgeOfflineError(offline.distro, offline.drive, offline.driveProject)
  const moveEnd = connectionId ? null : endOfWslMoveHolding(store, worktreeId, cwd)
  if (moveEnd) {
    const committed = !!worktreeId && isWslMoveWorkspaceHostOwned(worktreeId)
    return (committed ? Promise.resolve(false) : isDaemonSessionProvenLive(sessionId)).then(
      async (live): Promise<PtyStartAdmission> => {
        if (!live) {
          await moveEnd
          return assertWorkspaceAcceptsNewPty(
            store,
            worktreeId,
            sessionId,
            cwd,
            passiveWslRestore,
            connectionId
          )
        }
        await assertFolderWorkspacePtyPathUsable(store, worktreeId, passiveWslRestore, connectionId)
        return refusal ? { elseRefuse: refusal } : 'live-session'
      }
    )
  }
  // A moved project's terminals run on its host now. A session that outlived its move here (one
  // restored after the move's gate looked) must not come back through the bridge on the old copy.
  if (!connectionId && worktreeId && isWslMoveWorkspaceHostOwned(worktreeId)) {
    return Promise.reject(
      new WslMoveProjectFencedError(wslMoveHostDistro(wslMoveProjectRefForWorkspace(worktreeId)))
    )
  }
  // An offline bridge project starts no terminal or agent here; only a live session reattaches.
  if (refusal) {
    return isDaemonSessionProvenLive(sessionId).then((live): PtyStartAdmission => {
      if (!live) {
        throw refusal
      }
      return { elseRefuse: refusal }
    })
  }
  if (isPtyStartHeldByMove(store, { worktreeId, cwd, connectionId })) {
    return assertReattachesLiveSession(sessionId, worktreeId).then(
      async (): Promise<PtyStartAdmission> => {
        await assertFolderWorkspacePtyPathUsable(store, worktreeId, passiveWslRestore, connectionId)
        return 'live-session'
      }
    )
  }
  return assertFolderWorkspacePtyPathUsable(store, worktreeId, passiveWslRestore, connectionId)
}

/** The cwd, a repo worktree's path, or a folder workspace's folder: a reattach may carry no cwd. */
export function wslBridgeOfflineSubjectOfPty(
  store: SpawnFolderStore | undefined,
  worktreeId: string | undefined,
  cwd?: string
): WslBridgeOfflineSubject | null {
  const scope = worktreeId ? parseWorkspaceKey(worktreeId) : null
  const selected =
    store && scope?.type === 'folder' ? resolveSpawnFolder(store, scope.folderWorkspaceId) : null
  const workspacePath =
    selected?.kind === 'selected'
      ? selected.value.workspace.folderPath
      : worktreeId
        ? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
        : null
  return wslBridgeOfflineSubjectOfPath(cwd) ?? wslBridgeOfflineSubjectOfPath(workspacePath)
}

/** Only a spawn on this machine starts in a folder a WSL move can be taking. */
export function localPtySpawnCwd(args: {
  connectionId?: string | null
  cwd?: string
}): string | undefined {
  return args.connectionId ? undefined : args.cwd
}

async function assertReattachesLiveSession(
  sessionId: string | undefined,
  worktreeId: string | undefined
): Promise<void> {
  if (!(await isDaemonSessionProvenLive(sessionId))) {
    // A committed move's project names its host: "try again when the move finishes" never comes true.
    throw new WslMoveProjectFencedError(
      worktreeId ? wslMoveHostDistro(wslMoveProjectRefForWorkspace(worktreeId)) : null
    )
  }
}

export function assertFolderWorkspacePtyPathUsable(
  store: Store | undefined,
  worktreeId: string | undefined,
  passiveWslRestore = false,
  connectionId?: string | null
): Promise<void> | void {
  const workspaceScope = typeof worktreeId === 'string' ? parseWorkspaceKey(worktreeId) : null
  if (!store || workspaceScope?.type !== 'folder') {
    return
  }
  const selected = resolveSpawnFolder(store, workspaceScope.folderWorkspaceId, connectionId)
  if (selected.kind === 'missing') {
    throw new Error('folder_workspace_path_scope_not_found')
  }
  if (selected.kind !== 'selected') {
    return getFolderWorkspacePathStatus(store, {
      scope: 'folder-workspace',
      folderWorkspaceId: workspaceScope.folderWorkspaceId
    }).then(assertFolderWorkspacePathUsable)
  }
  return checkFolderWorkspacePtyPath(
    selected.value.workspace,
    selected.value.hostId,
    passiveWslRestore
  )
}

/** A passive check holds before touching a stopped distro; only the user's spawn may start it. */
async function checkFolderWorkspacePtyPath(
  workspace: Pick<FolderWorkspace, 'folderPath'>,
  hostId: ExecutionHostId,
  passiveWslRestore: boolean
): Promise<void> {
  const checkPath = () => getResolvedFolderWorkspacePathStatus(workspace, hostId)
  if (hostId !== 'local') {
    assertFolderWorkspacePathUsable(await checkPath())
    return
  }
  // Before the stat below, which would boot the distro.
  assertWslBridgePathOnline(workspace.folderPath)
  if (passiveWslRestore) {
    const blocked = await blockedWslDistroForPath(workspace.folderPath)
    if (blocked?.state === 'offline') {
      throw new WslBridgeOfflineError(blocked.distro, blocked.drive, blocked.driveProject)
    }
    if (blocked) {
      throw new Error(wslDistroHoldMessage(blocked.distro, blocked.state))
    }
    assertFolderWorkspacePathUsable(await checkPath())
    return
  }
  assertFolderWorkspacePathUsable(
    await runAsWslUserAct(wslDistroForPath(workspace.folderPath), checkPath)
  )
}

export function resolvePtySpawnStartupCwd(
  store: Store | undefined,
  worktreeId: string | undefined,
  cwd: string | undefined,
  missingDirFallback?: TerminalStartupCwdMissingDirFallback,
  connectionId?: string | null
): string | undefined {
  let effectiveCwd = cwd
  if (!connectionId && store && worktreeId) {
    const meta = readWorktreeMetaForHost(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
    if (meta?.taskFolderRoot) {
      const worktreeCheckoutPath = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
      if (
        !effectiveCwd ||
        (worktreeCheckoutPath && path.resolve(effectiveCwd) === path.resolve(worktreeCheckoutPath))
      ) {
        effectiveCwd = meta.taskFolderRoot
      }
    }
  }
  return resolveTerminalStartupCwdForWorkspace({
    workspaceId: worktreeId && physicalWorkspaceOf(worktreeId),
    requestedCwd: effectiveCwd,
    missingDirFallback,
    resolveFolderWorkspacePath: (folderWorkspaceId) =>
      store
        ? (() => {
            const result = resolveQualifiedFolderWorkspaceResult(
              {
                folderWorkspaces: store.getFolderWorkspaces(),
                projectGroups: store.getProjectGroups(),
                repos: store.getRepos()
              },
              folderWorkspaceId,
              getConnectionExecutionHostId(connectionId)
            )
            return result.kind === 'selected' ? result.value.workspace.folderPath : undefined
          })()
        : undefined
  })
}

type SpawnFolderStore = Pick<Store, 'getProjectGroups' | 'getRepos'> &
  Partial<Pick<Store, 'getFolderWorkspaces'>>

function resolveSpawnFolder(store: SpawnFolderStore, id: string, connectionId?: string | null) {
  return resolveQualifiedFolderWorkspaceResult(
    {
      folderWorkspaces: store.getFolderWorkspaces?.() ?? [],
      projectGroups: store.getProjectGroups(),
      repos: store.getRepos()
    },
    id,
    getConnectionExecutionHostId(connectionId)
  )
}
