/**
 * A project the move leaves on this computer, once the user acts on it: the same folder added on
 * the distro's host, then this copy removed. Neither ever happens without a click.
 */
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { startStoppedWslHostForUserAct } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { ConfirmedUnsavedDiscards } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { deleteFolderWorkspaceUnlessUnsaved } from '@/components/sidebar/workspace-actions/deletion/folder-workspace-delete'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMoveRowRef } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { findWslHostForDistro, localRepo, wslMoveRowIsHere } from './wsl-move-scope-rows'

export type WslMoveLeftOutProject = WslMoveRowRef & {
  /** Its folder as the host names it. */
  hostPath: string
  /** Main found a project at that folder on the host. */
  onHost: boolean
  /** Some of its folders are outside the distro, so the host can't open them. */
  hasOutsideFolders?: boolean
}

export type WslMoveLeftOutStep = 'add' | 'remove'

type LeftOutState = Pick<AppState, 'repos' | 'folderWorkspaces' | 'runtimeEnvironments'>

function hostEnvironmentId(
  environments: AppState['runtimeEnvironments'],
  distro: string
): string | null {
  return environments.find((entry) => findWslHostForDistro([entry], distro))?.id ?? null
}

/** What the user can do next, from the catalogs this window holds: asking never reaches the distro. */
export function wslMoveLeftOutStep(
  state: LeftOutState,
  project: WslMoveLeftOutProject,
  distro: string
): WslMoveLeftOutStep | null {
  if (!wslMoveRowIsHere({ repos: state.repos, folders: selectFolderWorkspaces(state) }, project)) {
    return null
  }
  if (project.onHost) {
    return 'remove'
  }
  const environmentId = hostEnvironmentId(state.runtimeEnvironments, distro)
  if (!environmentId) {
    return null
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  const folder = normalizeRuntimePathForComparison(project.hostPath)
  return state.repos.some(
    (repo) =>
      getRepoExecutionHostId(repo) === hostId &&
      normalizeRuntimePathForComparison(repo.path) === folder
  )
    ? 'remove'
    : 'add'
}

/** The ordinary Add on the host, which tells the user why when it fails; null when it added nothing. */
export async function addWslMoveLeftOutOnHost(
  project: WslMoveLeftOutProject,
  name: string,
  distro: string
): Promise<Repo | null> {
  const state = useAppStore.getState()
  const runtimeEnvironmentId = hostEnvironmentId(state.runtimeEnvironments, distro)
  // The add wakes only a host Orca stopped idle, so a distro stopped elsewhere is started first.
  if (!runtimeEnvironmentId || !(await startStoppedWslHostForUserAct(runtimeEnvironmentId))) {
    return null
  }
  const repo = project.kind === 'repo' ? localRepo(state, project.id) : undefined
  return state.addRepoPath(project.hostPath, repo && !isFolderRepo(repo) ? 'git' : 'folder', {
    runtimeEnvironmentId,
    displayName: name
  })
}

export function openWslMoveLeftOutRemoval(repoId: string, name: string, distro: string): void {
  useAppStore.getState().openModal('confirm-remove-folder', {
    repoId,
    displayName: name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    alsoOnWslHost: distro
  })
}

/** Removes only Orca's row: the group's Archive script could change files, so it never runs here. */
export async function removeWslMoveLeftOutFolder(
  folderWorkspaceId: string,
  name: string,
  confirmedDiscards?: ConfirmedUnsavedDiscards
): Promise<void> {
  await deleteFolderWorkspaceUnlessUnsaved(
    useAppStore.getState,
    folderWorkspaceId,
    LOCAL_EXECUTION_HOST_ID,
    {
      confirmedDiscards,
      remove: async () => {
        try {
          const reply = await window.api.folderWorkspaces.delete({
            folderWorkspaceId,
            runHooks: false
          })
          return typeof reply === 'boolean' ? reply : reply.deleted
        } catch (error) {
          toast.error(
            translate('wslMove.leftOut.removeFailed', 'Couldn’t remove {{name}} from Orca', {
              name
            }),
            { description: readIpcErrorDetail(error) ?? String(error) }
          )
          return false
        }
      }
    }
  )
}
