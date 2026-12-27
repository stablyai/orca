/** The user's confirmed move of a C:\ project's worktrees out of its distro. */
import { app } from 'electron'
import { windowsDrivePathToLinux } from '#shared/file-access/wsl-paths'
import type {
  DistroWorktreeMoveRequest,
  DistroWorktreeMoveResult
} from '#shared/wsl-move/distro-worktree-move-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import { getOrcaProfileListState } from '../../orca-profiles/profile-index-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { readProfileProjectTransferState } from '../../orca-profiles/project-transfer/profile-project-domain-state'
import type { Store } from '../../persistence/loading-store/store'
import { pauseWslMoveScope } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-pause'
import { wslMoveResumeWhen } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-run-end'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  dismissDistroWorktreeMoveNotice,
  listDistroWorktreeMoveNotices
} from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-notices'
import { planDistroMoveDriveLinks } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-drive-links'
import { startDistroWorktreeMove } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-start'
import {
  DEFAULT_WSL_AUTOMOUNT_ROOT,
  wslAutomountRootFor
} from '../../wsl/filesystem/wsl-automount-roots'
import {
  alignWslDriveProjectLineEndings,
  previewWslDriveProjectWindowsGit,
  type WslDriveProjectDeps
} from '../../wsl/filesystem/wsl-drive-project-windows-git'
import { runAsWslBridgeMove } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { distroWorktreeMovePlanDeps } from './distro-worktree-move-wiring'
import { restartToFinishMove } from './restart-to-finish-move'
import { createWslMoveDriverDeps } from './wsl-move-driver-wiring'

export function registerDistroWorktreeMoveHandler(
  store: Store,
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar,
  /** Throws where the move isn't offered. */
  projectDeps: () => WslDriveProjectDeps
): void {
  ipc.handle('wslDriveProject:worktreeMoveNotices', (_event, projectId: unknown) =>
    isText(projectId)
      ? listDistroWorktreeMoveNotices(app.getPath('userData'), {
          profileId: getOrcaProfileListState().activeProfileId,
          projectId
        })
      : []
  )
  ipc.handle('wslDriveProject:dismissWorktreeMoveNotice', (_event, migrationId: unknown) => {
    if (isText(migrationId)) {
      dismissDistroWorktreeMoveNotice(app.getPath('userData'), migrationId)
    }
  })
  ipc.handle(
    'wslDriveProject:moveWorktrees',
    async (event, args: unknown): Promise<DistroWorktreeMoveResult> => {
      const driveDeps = projectDeps()
      const plan = distroWorktreeMovePlanDeps(store, driveDeps)
      const request = parseRequest(args)
      const { activeProfileId } = getOrcaProfileListState()
      const pauseDeps = createWslMoveDriverDeps(store, runtime, 'user', 'pause-only')
      let restarting = false
      let distro: string | null = null
      return runAsWslBridgeMove(() =>
        startDistroWorktreeMove(
          {
            userDataPath: app.getPath('userData'),
            profileId: activeProfileId,
            plan,
            previewProject: (projectId) => previewWslDriveProjectWindowsGit(driveDeps, projectId),
            planDriveLinks: (projectId, moving) =>
              planDistroMoveDriveLinks(driveDeps, projectId, moving),
            alignLineEndings: (projectId) => alignWslDriveProjectLineEndings(driveDeps, projectId),
            inDistro: (name, windowsPath) => {
              distro = name
              const mounted = windowsDrivePathToLinux(windowsPath)
              if (mounted === null) {
                throw new Error('distro_worktree_target_not_on_drive')
              }
              return `${wslAutomountRootFor(name)}${mounted.slice(DEFAULT_WSL_AUTOMOUNT_ROOT.length)}`
            },
            readProfileState: async () => {
              await store.flushPendingOrThrowAsync()
              return readProfileProjectTransferState(activeProfileId, getProfileUserDataPath())
                .state
            },
            hasAgentTerminal: async (scope) =>
              (await pauseDeps.gateInputs(scope)).panes.some(({ agent }) => agent?.ownsForeground),
            pause: (scope) => pauseWslMoveScope(pauseDeps, scope),
            restart: () => {
              restarting = true
            },
            now: () => new Date()
          },
          request
        )
      ).finally(async () => {
        if (restarting) {
          // Out here, so the quit gets none of the move's access to offline folders.
          restartToFinishMove(event, 'distro-worktree-move')
        } else if (distro !== null) {
          pauseDeps.resumePausedWorkspaces(await wslMoveResumeWhen(distro))
        }
      })
    }
  )
}

function parseRequest(value: unknown): DistroWorktreeMoveRequest {
  if (!isPlainRecord(value) || !isText(value.projectId) || !Array.isArray(value.worktrees)) {
    throw new Error('distro_worktree_move_invalid_args')
  }
  const worktrees = value.worktrees.map((row: unknown) => {
    if (
      !isPlainRecord(row) ||
      !isText(row.path) ||
      !(row.branch === null || isText(row.branch)) ||
      !isText(row.commit) ||
      !isText(row.targetPath)
    ) {
      throw new Error('distro_worktree_move_invalid_args')
    }
    const { path, branch, commit, targetPath } = row
    return { path, branch, commit, targetPath }
  })
  return {
    projectId: value.projectId,
    worktrees,
    alignLineEndings: value.alignLineEndings === true
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
