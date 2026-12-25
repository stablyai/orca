import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { Project, ProjectUpdateArgs } from '#shared/project/project-types'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  refreshDueRepoGitRemoteIdentities,
  scheduleMissingRepoGitRemoteIdentityEnrichment,
  scheduleRepoGitUsernameEnrichment
} from '../../workspaces/catalog/lazy-repo-git-enrichment'
import { onMainWindowFocused } from '../../window/visibility/main-window-visibility'
import { invalidateAuthorizedRootsCache } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import { refreshProjectsWhenRetiredNoticeQueued } from './wsl-retired-notice-projects-refresh'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../../workspaces/watchers/base-directory/worktree-base-directory-watcher'
import { ProjectUpdateIpcArgs, parseProjectGroupIpcArgs } from './repo-ipc-arg-schemas'
import {
  visibleProjectHostSetups,
  visibleRepos
} from '../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import {
  assertWslMoveProjectWritable,
  assertWslMoveReposWritable,
  isWslMoveSourceHost
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { listAndRecordWslMovedProjects } from '../../persistence/moving-wsl-projects/desktop-state/wsl-moved-projects'
import { withLocalWslMovedChatIds } from '../../persistence/moving-wsl-projects/desktop-state/wsl-moved-local-chat-ids'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  forgetHostRepoCatalogRepo,
  listHostRepoCatalogSeeds
} from '../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { isGatedOffWslHost } from '../../wsl/host-lifecycle/wsl-host-gate'
import { forgetRemovedProjectWorkspaces } from '../../runtime/workspace-layout/remote-server-removed-project'
import type { ChatTabsPart } from '../../runtime/session-tabs/chat/chat-tabs-part'
import type { WorkspaceLayouts } from '../../runtime/workspace-layout/workspace-layouts-contract'
import { notifyWatchedWorktreeCatalogChanged } from '../../workspaces/catalog/watched-worktree-catalog-notification'
import { reposReadByOtherGit } from '../../workspaces/execution-host/project-runtime-change'
import { trackProjectMembersUpdate } from '../../telemetry/multi-repo-project-telemetry'

let stopRefreshingOnFocus: (() => void) | null = null

export function registerRepoCatalogHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  runtime: Pick<OrcaRuntimeService, 'removeProject'> & {
    parts: {
      chats: Pick<ChatTabsPart, 'workspaceChatRecords'>
      layout: Pick<WorkspaceLayouts, 'remoteServerLayouts'>
    }
  },
  ipc: IpcHandleRegistrar
): void {
  // Enrichment deduplicates by callback identity; per-call closures accumulate broadcasts during slow sweeps.
  const broadcastReposChanged = (): void => notifyReposChanged(mainWindow)
  // Paired and mobile clients and watchers too, not only this window.
  refreshProjectsWhenRetiredNoticeQueued(store, broadcastReposChanged)
  // macOS window recreation re-registers these handlers.
  stopRefreshingOnFocus?.()
  stopRefreshingOnFocus = onMainWindowFocused(() =>
    refreshDueRepoGitRemoteIdentities(store, broadcastReposChanged)
  )

  ipc.handle('repos:list', () => {
    scheduleMissingRepoGitRemoteIdentityEnrichment(store, { onChanged: broadcastReposChanged })
    // Git/gh username discovery must not block synchronous listing; completion triggers a refresh (#7225).
    scheduleRepoGitUsernameEnrichment(store, { onChanged: broadcastReposChanged })
    return visibleRepos(store)
  })

  // The local rows `repos:list` hides once their WSL host owns them; read-only, for their chats.
  // Startup hydration calls this first, so it also records them for when those rows are gone.
  ipc.handle('repos:listWslMoved', async () => {
    const userDataPath = getAppEnvironment().getPath('userData')
    const moved = await listAndRecordWslMovedProjects(userDataPath, () => ({
      repos: store.getRepos(),
      folderWorkspaces: store.getFolderWorkspaces()
    }))
    // No moved projects leaves nothing to filter; skip loading the WSL move wiring.
    if (moved.length === 0) {
      return moved
    }
    const { withoutRemovedWslMovedProjects } = await import('../wsl/wsl-move-new-host-wiring')
    return withLocalWslMovedChatIds(await withoutRemovedWslMovedProjects(moved, userDataPath), () =>
      runtime.parts.chats.workspaceChatRecords.listSaved()
    )
  })

  // Desktop-only reads (environment registry and saved state): never wakes a stopped distro.
  ipc.handle('repos:listHostCatalogSnapshots', async () =>
    listHostRepoCatalogSeeds(
      store.parts.hostRepoCatalogSnapshots,
      (await listEnvironments(getAppEnvironment().getPath('userData'))).filter(
        (environment) => !isGatedOffWslHost(environment)
      )
    )
  )

  ipc.handle('projects:list', () => {
    scheduleMissingRepoGitRemoteIdentityEnrichment(store, { onChanged: broadcastReposChanged })
    return store.getProjects()
  })

  ipc.handle('projects:update', (_event, rawArgs: ProjectUpdateArgs): Project | null => {
    const args = parseProjectGroupIpcArgs(
      ProjectUpdateIpcArgs,
      rawArgs,
      'project_update_invalid_args'
    )
    const project = store.getProjects().find((entry) => entry.id === args.projectId)
    assertWslMoveReposWritable(store, project?.sourceRepoIds ?? [])
    const finishMembersTelemetry = trackProjectMembersUpdate(project)
    const runtimeBefore = project?.localWindowsRuntimePreference
    const updated = store.updateProject(args.projectId, args.updates)
    if (updated) {
      finishMembersTelemetry(updated)
      notifyReposChanged(mainWindow)
      for (const repoId of reposReadByOtherGit(runtimeBefore, updated)) {
        notifyWatchedWorktreeCatalogChanged(mainWindow, repoId)
      }
    }
    return updated
  })

  ipc.handle('projectHostSetups:list', () => {
    scheduleMissingRepoGitRemoteIdentityEnrichment(store, { onChanged: broadcastReposChanged })
    return visibleProjectHostSetups(store)
  })

  ipc.handle(
    'repos:reorder',
    (_event, args: { orderedIds: string[] }): { status: 'applied' | 'rejected' } => {
      // Reject stale drag permutations so the renderer can resync after concurrent changes.
      const ids = Array.isArray(args?.orderedIds) ? args.orderedIds : []
      const applied = store.reorderRepos(ids)
      if (applied) {
        notifyReposChanged(mainWindow)
        return { status: 'applied' }
      }
      return { status: 'rejected' }
    }
  )

  ipc.handle(
    'repos:reorderForHost',
    (
      _event,
      args: { orderedIds: string[]; hostId: string }
    ): { status: 'applied' | 'rejected' } => {
      const hostId = normalizeExecutionHostId(args?.hostId)
      if (!hostId) {
        return { status: 'rejected' }
      }
      const ids = Array.isArray(args?.orderedIds) ? args.orderedIds : []
      const applied = store.parts.repos.reorderReposForHost(ids, hostId)
      if (applied) {
        notifyReposChanged(mainWindow)
        return { status: 'applied' }
      }
      return { status: 'rejected' }
    }
  )

  // Removal is host-scoped because repo IDs can collide.
  ipc.handle('repos:removeForHost', async (_event, args: { repoId: string; hostId: string; hostScoped?: boolean }) => {
    const hostId = normalizeExecutionHostId(args.hostId)
    if (!hostId) {
      throw new Error(`Invalid host ID: ${args.hostId}`)
    }
    if (isWslMoveSourceHost(hostId)) {
      assertWslMoveProjectWritable(store, { repoId: args.repoId })
    }
    const row = store
      .getRepos()
      .find((repo) => repo.id === args.repoId && getRepoExecutionHostId(repo) === hostId)
    const host = parseExecutionHostId(hostId)
    // Runtime sweeps stop local/SSH sessions absent from renderer listings; paired-server rows are residue.
    if (row && host?.kind !== 'runtime') {
      await runtime.removeProject(row, 'window', undefined, { hostScoped: args.hostScoped === true })
      await store.flushPendingOrThrowAsync()
      scheduleCurrentWorktreeBaseDirectoryWatcherSync()
      return
    }
    store.removeProjectForHost(
      { id: args.repoId, executionHostId: hostId },
      'window',
      { hostScoped: args.hostScoped === true }
    )
    if (host?.kind === 'runtime') {
      forgetHostRepoCatalogRepo(
        store.parts.hostRepoCatalogSnapshots,
        host.environmentId,
        args.repoId
      )
      const { remoteServerLayouts } = runtime.parts.layout
      await remoteServerLayouts.partitions.ready()
      forgetRemovedProjectWorkspaces(remoteServerLayouts, host.environmentId, args.repoId)
  ipc.handle(
    'repos:removeForHost',
    async (_event, args: { repoId: string; hostId: string; hostScoped?: boolean }) => {
      const hostId = normalizeExecutionHostId(args.hostId)
      if (!hostId) {
        throw new Error(`Invalid host ID: ${args.hostId}`)
      }
      if (isWslMoveSourceHost(hostId)) {
        assertWslMoveProjectWritable(store, { repoId: args.repoId })
      }
      const row = store
        .getRepos()
        .find((repo) => repo.id === args.repoId && getRepoExecutionHostId(repo) === hostId)
      const host = parseExecutionHostId(hostId)
      // Runtime sweeps stop local/SSH sessions absent from renderer listings; paired-server rows are residue.
      if (row && host?.kind !== 'runtime') {
        await runtime.removeProject(row, undefined, { hostScoped: args.hostScoped === true })
        await store.flushPendingOrThrowAsync()
        scheduleCurrentWorktreeBaseDirectoryWatcherSync()
        return
      }
      store.removeProjectForHost(
        { id: args.repoId, executionHostId: hostId },
        { hostScoped: args.hostScoped === true }
      )
      if (host?.kind === 'runtime') {
        forgetHostRepoCatalogRepo(
          store.parts.hostRepoCatalogSnapshots,
          host.environmentId,
          args.repoId
        )
        if (runtime.remoteServerLayouts) {
          await runtime.remoteServerLayouts.partitions.ready()
          forgetRemovedProjectWorkspaces(
            runtime.remoteServerLayouts,
            host.environmentId,
            args.repoId
          )
        }
      }
      await store.flushPendingOrThrowAsync()
      invalidateAuthorizedRootsCache()
      notifyReposChanged(mainWindow)
    }
  )
}
