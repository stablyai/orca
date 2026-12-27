// WSL-runtime Windows-drive project -> Windows Git or Windows; off Windows, or Windows Git with the WSL hosts gate closed, refused.
import { app, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { WSL_DRIVE_PROJECT_HANDLER_CHANNELS } from './lazy-wsl-drive-project-handlers'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerWslDriveUncConversionHandlers } from './wsl-drive-unc-conversion-handlers'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readWorktreeLinks } from './wsl-drive-worktree-links'
import { resolveLocalProjectRuntimeForProject } from '../../workspaces/execution-host/local-project-runtime-resolution'
import { runAsWslBridgeMove } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { wslHostsAcceptNewWork, wslHostsOptedIn } from '../../wsl/host-lifecycle/wsl-host-gate'
import type { WslDriveProjectTarget } from '../../../shared/wsl-move/wsl-drive-project-types'
import {
  isWslMappedDriveLastKnownInWsl,
  wslMappedDriveAnswers
} from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { isGuessedWslMappedDriveAnswer } from '../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  alignWslDriveProjectLineEndings,
  convertWslDriveProjectToWindowsGit,
  previewWslDriveProjectWindowsGit,
  type WslDriveProjectDeps
} from '../../wsl/filesystem/wsl-drive-project-windows-git'
import {
  classifyDriveLetters,
  settledDriveLetterKinds
} from '../../wsl/filesystem/drive-letter-kinds'
import { noWslForMappedDrives } from '../../wsl/filesystem/wsl-mapped-drive-verification'
import {
  isDistroFolder,
  readRunningDistroDriveMounts,
  windowsDrivePathOf
} from '../../wsl/filesystem/wsl-drive-unc-mounts'
import { repairWslDriveProjectWorktreesForRuntime } from '../../wsl/filesystem/wsl-drive-converted-worktree-links'
import { readWorktreeRecordsInUse } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-kept-records'
import { planDistroWorktreeMoves } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-plan'
import { registerDistroWorktreeMoveHandler } from './distro-worktree-move-handler'
import {
  distroWorktreeMovePlanDeps,
  isProjectOnWindows,
  projectDistro,
  startProjectDistro
} from './distro-worktree-move-wiring'
import { withoutWslRuntimeRetiredNotices } from '../../wsl/filesystem/wsl-drive-project-new-default'

export function registerWslDriveProjectHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  if (ipc === ipcMain) {
    for (const channel of WSL_DRIVE_PROJECT_HANDLER_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
  registerWslDriveUncConversionHandlers(store, runtime, ipc)
  registerWindowsTargetHandlers(store, runtime, ipc)
  registerDistroWorktreeMoveHandler(store, runtime, ipc, () => moveDeps(store))
  ipc.handle('wslDriveProject:preview', async (_event, projectId: unknown, target: unknown) => {
    const parsedTarget = readTarget(target)
    return previewWslDriveProjectWindowsGit(
      gatedDeps(store, parsedTarget),
      requireId(projectId),
      parsedTarget
    )
  })
  ipc.handle('wslDriveProject:convert', async (_event, args: unknown) => {
    const request = typeof args === 'object' && args !== null ? args : {}
    const alignLineEndings = 'alignLineEndings' in request && request.alignLineEndings === true
    const target = readTarget('target' in request ? request.target : undefined)
    return convertWslDriveProjectToWindowsGit(
      gatedDeps(store, target),
      requireId('projectId' in request ? request.projectId : undefined),
      { alignLineEndings, target }
    )
  })
  // A user's click only; Git for Windows rewrites just the named worktrees' links.
  ipc.handle('wslDriveProject:repairWorktrees', async (_event, args: unknown) => {
    const request = typeof args === 'object' && args !== null ? args : {}
    const target = readTarget('target' in request ? request.target : undefined)
    const gated = gatedDeps(store, target)
    const projectId = requireId('projectId' in request ? request.projectId : undefined)
    const repoId = requireId('repoId' in request ? request.repoId : undefined)
    const deps = { ...gated, isOnWindows: isProjectOnWindows(gated, projectId) }
    const distro = projectDistro(deps, projectId)
    const mounts = distro ? await readRunningDistroDriveMounts(distro) : null
    const result = await repairWslDriveProjectWorktreesForRuntime(
      distro && Array.isArray(mounts)
        ? {
            ...deps,
            drivePathOf: (path) => windowsDrivePathOf(path, mounts),
            isDistroFolder: (...paths) => isDistroFolder(distro, ...paths, mounts)
          }
        : // Unasked, the distro may have any of them itself, so all are left alone.
          { ...deps, ...(distro && { drivePathOf: () => null }) },
      { projectId, repoId }
    )
    if (!distro || Array.isArray(mounts) || result.outcome !== 'repaired' || !result.skipped) {
      return result
    }
    return mounts === 'stopped'
      ? { outcome: 'distro-stopped', distro }
      : { outcome: 'failed', detail: 'distro-unverifiable' }
  })
}

function registerWindowsTargetHandlers(
  store: Store,
  runtime: OrcaRuntimeService,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('wslDriveProject:checkWorktreeMoves', async (_event, args: unknown) => {
    const request = typeof args === 'object' && args !== null ? args : {}
    const projectId = requireId('projectId' in request ? request.projectId : undefined)
    const deps = moveDeps(store)
    if ('startDistro' in request && request.startDistro === true) {
      await startProjectDistro(deps, projectId)
    }
    const planDeps = distroWorktreeMovePlanDeps(store, deps)
    // The way out of an offline folder may read it, as a move to a WSL host does.
    const plan = await runAsWslBridgeMove(() =>
      planDistroWorktreeMoves(
        {
          ...planDeps,
          listChats: () => runtime.workspaceChatRecords.listContinuable(),
          readSavedState: () => {
            const workspaceSession = store.getWorkspaceSession()
            return {
              repos: store.getRepos(),
              worktreeMeta: store.getAllWorktreeMeta(),
              workspaceSession
            }
          }
        },
        projectId
      )
    )
    if (plan.outcome !== 'checked' || plan.worktrees.length === 0) {
      return plan
    }
    const moving = new Set(plan.worktrees.map(({ path }) => path))
    const { paths, blocked } = await planDeps.planDriveLinks(projectId, moving)
    return paths.length > 0 || blocked.length > 0 ? { ...plan, onDrive: { paths, blocked } } : plan
  })
  ipc.handle('wslDriveProject:alignLineEndings', async (_event, projectId: unknown) =>
    alignWslDriveProjectLineEndings(gatedDeps(store, 'windows'), requireId(projectId))
  )
  // Removes only the shown ids, so a repo main queued after the window read the list survives.
  ipc.handle('wslDriveProject:ackRetiredNotices', (_event, repoIds: unknown) => {
    const ids = Array.isArray(repoIds) ? repoIds.filter((id) => typeof id === 'string') : []
    const update = withoutWslRuntimeRetiredNotices(store.getSettings(), ids)
    if (update) {
      // Broadcast, so every window's copy drops the ids now rather than at relaunch.
      store.updateSettings(update, { notifyListeners: true })
    }
  })
  // Never reads a drive: reading one mapped to a distro share would boot the distro.
  ipc.handle('wslDriveProject:mappedDrives', async (_event, letters: unknown, options: unknown) => {
    // The classifier's own answer first: it keeps another machine's share, saved answers keep only WSL.
    const classified = settledDriveLetterKinds()
    const known = [
      ...classified,
      ...wslMappedDriveAnswers()
        .filter(
          (answer) =>
            !isGuessedWslMappedDriveAnswer(answer) &&
            !classified.some((kind) => kind.letter === answer.letter)
        )
        .map(({ letter, share }) => ({ letter, share }))
    ]
    // Settled answers only: an advisory must not start a classification of its own.
    if (
      typeof options === 'object' &&
      options !== null &&
      'knownOnly' in options &&
      options.knownOnly === true
    ) {
      return known
    }
    const unknown = (Array.isArray(letters) ? letters : [])
      .filter((letter): letter is string => typeof letter === 'string')
      .map((letter) => letter.toUpperCase())
      .filter((letter) => !known.some((answer) => answer.letter === letter))
    // No WSL here: no unanswered drive can map into a distro, so each is answered as a Windows
    // drive (the open-time ask can offer "Use Windows") and nothing is classified.
    if (noWslForMappedDrives()) {
      return [...known, ...[...new Set(unknown)].map((letter) => ({ letter, share: null }))]
    }
    return [...known, ...(unknown.length > 0 ? await classifyDriveLetters(unknown) : [])]
  })
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new Error('wsl_drive_project_invalid_args')
  }
  return value
}

function readTarget(value: unknown): WslDriveProjectTarget {
  return value === 'windows' ? 'windows' : 'windows-git'
}

function gatedDeps(store: Store, target: WslDriveProjectTarget): WslDriveProjectDeps {
  // Windows Git under WSL agents is a WSL-hosts feature; leaving WSL for Windows needs no host.
  return projectDeps(store, target === 'windows' || wslHostsOptedIn(store.getSettings()))
}

/** Moving workspaces to Windows needs no host either, but a remote stop still holds it. */
function moveDeps(store: Store): WslDriveProjectDeps {
  return projectDeps(store, wslHostsAcceptNewWork())
}

function projectDeps(store: Store, isAllowed: boolean): WslDriveProjectDeps {
  if (process.platform !== 'win32' || !isAllowed) {
    throw new Error('wsl_drive_project_unavailable')
  }
  return {
    getProjects: () => store.getProjects(),
    getRepos: () => store.getRepos(),
    resolveRuntime: (project) => {
      const runtime = resolveLocalProjectRuntimeForProject(store, project)
      if (!runtime) {
        throw new Error('wsl_drive_project_runtime_unresolved')
      }
      return runtime
    },
    // Host Git on purpose: this checks whether Git for Windows can take the project over.
    runWindowsGit: async (args, cwd) =>
      (await gitExecFileAsync(args, { cwd, hostGit: true })).stdout,
    readWorktreeLinks: (commonDir) => readWorktreeLinks(app.getPath('userData'), commonDir),
    readWorktreeRecords: (commonDir) =>
      readWorktreeRecordsInUse(app.getPath('userData'), commonDir),
    driveMapsIntoWsl: (path) => isWslMappedDriveLastKnownInWsl(path.slice(0, 1))
  }
}
