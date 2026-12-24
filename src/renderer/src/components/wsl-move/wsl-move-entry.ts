/**
 * The move dialog's entry points (host row, project menu, project runtime setting). Each is
 * offered only where WSL hosts are: the internal gate open (the preload omits the API otherwise)
 * and the WSL hosts switch on. Main refuses every call with the gate closed regardless.
 */
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { wslHostMovableDistroOfPath } from '../../../../shared/file-access/wsl-paths'
import { wslMappedDrivePathToShare } from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { wslMoveRepoPaths } from '../../../../shared/wsl-move/wsl-move-repo-folders'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslMoveRowRef } from '../../../../shared/wsl-move/wsl-move-driver-types'
import {
  useWslHostsAcceptNewWork,
  useWslHostServerFilesMissing
} from '../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  useWslMappedDriveShare,
  useWslMappedDriveShares,
  wslMappedDriveLetterOf
} from './wsl-mapped-drive-share-store'
import { openWslMoveDialog } from './wsl-move-dialog-store'
import { wslBridgeMovableProjectCount } from './wsl-bridge-move-prompt-eligibility'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  findWslHostForDistro,
  wslMoveCatalogCandidates,
  wslMoveLocalProjectPaths
} from './wsl-move-scope-rows'

/** `only`: the projects that start checked; absent, every project of the distro does. */
export function openWslMoveDialogFor(
  distro: string,
  only?: WslMoveRowRef | readonly WslMoveRowRef[]
): void {
  void openWslMoveDialog({
    distro,
    only,
    catalogCandidates: () => {
      const state = useAppStore.getState()
      return wslMoveCatalogCandidates(
        { repos: state.repos, folders: selectFolderWorkspaces(state) },
        distro
      )
    }
  })
}

/** Where a local project can move: its distro's host, spelled as the host names the distro. */
export type WslMoveTarget = {
  distro: string
  /** Saved under a drive letter mapped to the distro's share; main reads that mapping itself. */
  viaMappedDrive?: boolean
}

const DRIVE_PATH = /^[A-Za-z]:[\\/]/
/** The host a local project's folder could move to, or null where no move is offered. */
export function useWslMoveTargetForPath(
  path: string | null | undefined,
  isLocal: boolean
): WslMoveTarget | null {
  const enabled = useWslHostsAcceptNewWork()
  const serverFilesMissing = useWslHostServerFilesMissing()
  const environments = useAppStoreKey('runtimeEnvironments')
  const offered = enabled && !serverFilesMissing && isLocal && path ? path : null
  // Only a drive that could map into a registered host's distro is asked about: with no WSL host,
  // or on C:, a right-click sends main nothing (main's answer may run a drive classifier).
  const askDrive =
    offered &&
    wslMappedDriveLetterOf(offered) !== 'C' &&
    typeof window.api?.wslDriveProject?.mappedDrives === 'function' &&
    environments.some(isWslHostRuntimeEnvironment)
      ? offered
      : null
  const share = useWslMappedDriveShare(askDrive)
  return offered ? wslMoveTargetOfPath(offered, share, environments) : null
}

/** `share` is the share a drive-letter `path`'s drive maps to, else null. */
export function wslMoveTargetOfPath(
  path: string,
  share: string | null,
  environments: Parameters<typeof findWslHostForDistro>[0]
): WslMoveTarget | null {
  const uncDistro = wslHostMovableDistroOfPath(path)
  const letter = path[0]?.toUpperCase() ?? ''
  const sharePath =
    uncDistro || !share || !DRIVE_PATH.test(path)
      ? null
      : wslMappedDrivePathToShare(path, { letter, share })
  const distro = uncDistro ?? (sharePath ? wslHostMovableDistroOfPath(sharePath) : null)
  const host = distro ? findWslHostForDistro(environments, distro) : null
  if (!host) {
    return null
  }
  return sharePath ? { distro: host.distro, viaMappedDrive: true } : { distro: host.distro }
}

/** The distro host a local WSL repo can move to, or null where no move is offered. */
export function useWslMoveTargetForRepo(
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'> | null | undefined
): WslMoveTarget | null {
  return useWslMoveTargetForPath(
    repo?.path,
    !!repo && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  )
}

/**
 * How many local projects a move from this distro would take, as the sidebar prompt counts them:
 * `\\wsl.localhost` paths and drive-letter paths whose drive maps into the distro, less the ones
 * the planner leaves behind (one the host already holds, or whose folder is already another
 * project on the host, or that another project of the move names first) and share-path repos
 * kept on the legacy Git split. A mapped-drive repo counts even on that list: the planner moves it.
 * Reads the catalog, host statuses, registered hosts and stored drive answers only; never touches
 * the distro.
 */
export function useWslMoveMovableCount(distro: string): number {
  const repos = useAppStoreKey('repos')
  const folders = useAppStore(selectFolderWorkspaces)
  const statuses = useAppStoreKey('wslHostStatuses')
  const environments = useAppStoreKey('runtimeEnvironments')
  const legacyIds = useAppStoreKey('settings', (settings) => settings?.wslDriveLegacyGitRepoIds)
  const paths = useMemo(() => wslMoveLocalProjectPaths({ repos, folders }), [repos, folders])
  // Every folder a project names: one on a drive that maps into the distro doesn't keep it here.
  const letters = useMemo(() => {
    const local = repos.filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
    return [
      ...new Set(
        [...paths, ...local.flatMap((repo) => wslMoveRepoPaths(repo))].flatMap(
          (path) => wslMappedDriveLetterOf(path) ?? []
        )
      )
    ]
  }, [paths, repos])
  const shares = useWslMappedDriveShares(letters)
  return useMemo(() => {
    const key = wslMoveOrchestratorDistroKey(distro)
    // Registered hosts too: one with no status this run (not connected yet, idle-stopped) still
    // lists its saved rows in the catalog, and a folder it holds still blocks the move.
    const hostIds = new Set([
      ...Object.values(statuses)
        .filter((status) => wslMoveOrchestratorDistroKey(status.distro) === key)
        .map((status) => toRuntimeExecutionHostId(status.environmentId)),
      ...environments
        .filter(isWslHostRuntimeEnvironment)
        .filter(
          (environment) => wslMoveOrchestratorDistroKey(environment.orcadDeployment.distro) === key
        )
        .map((environment) => toRuntimeExecutionHostId(environment.id))
    ])
    const mappedDrives = [...shares].flatMap(([letter, share]) =>
      share ? [{ letter, share }] : []
    )
    return wslBridgeMovableProjectCount(
      { repos, folders: folders ?? [], settings: { wslDriveLegacyGitRepoIds: legacyIds } },
      distro,
      hostIds,
      mappedDrives
    )
  }, [repos, folders, statuses, environments, legacyIds, shares, distro])
}
