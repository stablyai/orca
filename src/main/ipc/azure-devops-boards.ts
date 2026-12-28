import { resolve } from 'node:path'
import { ipcMain } from 'electron'
import type {
  AzureDevOpsAssignedWorkItemsPage,
  AzureDevOpsBacklogLevel,
  AzureDevOpsBacklogPage,
  AzureDevOpsBoardPage,
  AzureDevOpsTeam,
  AzureDevOpsTeamConfiguration,
  AzureDevOpsWorkItemDetail
} from '../../shared/azure-devops/boards-types'
import {
  AZURE_DEVOPS_REMOTE_REQUIRED_ERROR,
  AZURE_DEVOPS_REPO_UNVERIFIABLE_ERROR,
  azureDevOpsTeamRouteSegment,
  type AzureDevOpsBoardsRepoArgs,
  type AzureDevOpsTeamRoute
} from '../../shared/azure-devops/boards-repo-resolution'
import type { Repo } from '../../shared/repository/repo-types'
import { loadAzureDevOpsAssignedWorkItems } from '../azure-devops/boards/assigned-work-items-client'
import { loadAzureDevOpsBacklogPage } from '../azure-devops/boards/backlog-client'
import { loadAzureDevOpsBoardPage } from '../azure-devops/boards/board-items-client'
import { getAzureDevOpsBacklogViewSettings } from '../azure-devops/boards/backlog-view-settings-client'
import { getAzureDevOpsBacklogConfiguration } from '../azure-devops/boards/board-configuration-client'
import {
  listAzureDevOpsIterations,
  listAzureDevOpsTeams
} from '../azure-devops/boards/team-resolution'
import { getAzureDevOpsWorkItemDetail } from '../azure-devops/boards/work-item-client'
import { getAzureDevOpsWorkItemTypes } from '../azure-devops/boards/work-item-type-metadata'
import { isAzureDevOpsReviewCreationAuthenticated } from '../azure-devops/pull-request-creation'
import { getAzureDevOpsRepoRef, type AzureDevOpsRepoRef } from '../azure-devops/repository-ref'
import type { Store } from '../persistence/loading-store/store'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import {
  getRepoRoutingConnectionId,
  isRepoOnCatalogHost
} from '../../shared/execution-host/execution-host'

/** The same path can exist locally and on a remote host; the registration must match both. */
function findRegisteredRepo(store: Store, args: AzureDevOpsBoardsRepoArgs): Repo | null {
  const owner = args.connectionId ?? null
  // A runtime-owned row also routes as connection null; a local request must match a local repo.
  const ownedBy = (repo: Repo): boolean =>
    owner === null ? isRepoOnCatalogHost(repo) : getRepoRoutingConnectionId(repo) === owner
  if (args.repoId) {
    const repo = store.getRepo(args.repoId)
    if (repo && repo.path === args.repoPath && ownedBy(repo)) {
      return repo
    }
  }
  const repoPath = resolve(args.repoPath)
  return store.getRepos().find((repo) => resolve(repo.path) === repoPath && ownedBy(repo)) ?? null
}

// Why: a WSL project runs `git remote get-url` inside the distro; the renderer never knows that.
function resolveLocalGitOptions(
  store: Store,
  args: AzureDevOpsBoardsRepoArgs
): { wslDistro?: string } {
  if (args.connectionId) {
    return {}
  }
  const repo = findRegisteredRepo(store, args)
  return repo ? getLocalProjectWorktreeGitOptions(store, repo) : {}
}

async function resolveRepo(
  store: Store,
  args: AzureDevOpsBoardsRepoArgs
): Promise<{ repo: AzureDevOpsRepoRef; localGitOptions: { wslDistro?: string } }> {
  const connectionId = args.connectionId ?? null
  // The renderer names a path; only a repo the user registered may have its remote probed.
  if (!findRegisteredRepo(store, args)) {
    throw new Error('This repository is not registered in Orca.')
  }
  const localGitOptions = resolveLocalGitOptions(store, args)
  const repo = await getAzureDevOpsRepoRef(args.repoPath, connectionId, localGitOptions)
  if (!repo) {
    // Why: on a remote host a null probe is loss of contact, never a verdict about the remote.
    throw new Error(
      connectionId ? AZURE_DEVOPS_REPO_UNVERIFIABLE_ERROR : AZURE_DEVOPS_REMOTE_REQUIRED_ERROR
    )
  }
  return { repo, localGitOptions }
}

export function registerAzureDevOpsBoardsHandlers(
  store: Store,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'azureDevOpsBoards:isAuthenticated',
    async (_event, args: AzureDevOpsBoardsRepoArgs): Promise<boolean> => {
      const { localGitOptions } = await resolveRepo(store, args)
      return isAzureDevOpsReviewCreationAuthenticated(args.repoPath, args.connectionId ?? null, {
        localGitExecOptions: localGitOptions
      })
    }
  )

  ipc.handle(
    'azureDevOpsBoards:listTeams',
    async (_event, args: AzureDevOpsBoardsRepoArgs): Promise<AzureDevOpsTeam[]> => {
      const { repo } = await resolveRepo(store, args)
      return listAzureDevOpsTeams(repo)
    }
  )

  ipc.handle(
    'azureDevOpsBoards:getConfiguration',
    async (
      _event,
      args: AzureDevOpsBoardsRepoArgs & AzureDevOpsTeamRoute
    ): Promise<AzureDevOpsTeamConfiguration> => {
      const { repo } = await resolveRepo(store, args)
      const team = azureDevOpsTeamRouteSegment(args)
      const [backlog, iterations, workItemTypes] = await Promise.all([
        getAzureDevOpsBacklogConfiguration(repo, team),
        listAzureDevOpsIterations(repo, team),
        getAzureDevOpsWorkItemTypes(repo)
      ])
      // Why: the settings endpoint is keyed by team id only; a name-routed team has no per-user view.
      const viewSettings =
        args.teamId && backlog
          ? await getAzureDevOpsBacklogViewSettings(repo, args.teamId, backlog.levels)
          : null
      return {
        backlog,
        iterations,
        workItemTypes,
        repo: { organization: repo.organization ?? null, project: repo.project },
        viewSettings
      }
    }
  )

  ipc.handle(
    'azureDevOpsBoards:loadBacklog',
    async (
      _event,
      args: AzureDevOpsBoardsRepoArgs &
        AzureDevOpsTeamRoute & { level: AzureDevOpsBacklogLevel; columnFields?: string[] }
    ): Promise<AzureDevOpsBacklogPage> => {
      const { repo } = await resolveRepo(store, args)
      return loadAzureDevOpsBacklogPage(
        repo,
        azureDevOpsTeamRouteSegment(args),
        args.level,
        args.columnFields ?? []
      )
    }
  )

  ipc.handle(
    'azureDevOpsBoards:loadBoard',
    async (
      _event,
      args: AzureDevOpsBoardsRepoArgs & AzureDevOpsTeamRoute & { level: AzureDevOpsBacklogLevel }
    ): Promise<AzureDevOpsBoardPage | null> => {
      const { repo } = await resolveRepo(store, args)
      return loadAzureDevOpsBoardPage(repo, azureDevOpsTeamRouteSegment(args), args.level)
    }
  )

  ipc.handle(
    'azureDevOpsBoards:loadAssignedWorkItems',
    async (_event, args: AzureDevOpsBoardsRepoArgs): Promise<AzureDevOpsAssignedWorkItemsPage> => {
      const { repo } = await resolveRepo(store, args)
      return loadAzureDevOpsAssignedWorkItems(repo)
    }
  )

  ipc.handle(
    'azureDevOpsBoards:getWorkItem',
    async (
      _event,
      args: AzureDevOpsBoardsRepoArgs & { id: number; cachedIds?: number[] }
    ): Promise<AzureDevOpsWorkItemDetail | null> => {
      const { repo } = await resolveRepo(store, args)
      return getAzureDevOpsWorkItemDetail(repo, args.id, { cachedIds: args.cachedIds ?? [] })
    }
  )
}
