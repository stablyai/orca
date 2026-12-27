import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type {
  AutomationsChangedPayload,
  RuntimeClientEvent
} from '#shared/remote-runtime/session-graph/runtime-client-events'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceCleanupRunFinishedEvent } from '#shared/workspace-cleanup/workspace-cleanup-run'
import { composeWorktreeId } from '#shared/worktree/id'
import type { WorktreeSortOrderUpdate } from '#shared/worktree/metadata/sort-order-update'
import type { WorkspaceMetadataSet } from '#shared/worktree/metadata/workspace-metadata-set'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../../../workspaces/watchers/base-directory/worktree-base-directory-watcher'
import { wakeFolderRepoGitUpgradeWatch } from '../../../workspaces/catalog/folder-repo-git-upgrade-wake'
import { markWorktreeCatalogRefreshAnnounced } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { runWorktreeChangeInvalidators } from '../../../workspaces/catalog/worktree-change-invalidators'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { RepoWorktreeScans } from './repo-worktree-scans'

type CatalogDesktopSink = Pick<
  RuntimeNotifier,
  | 'reposChanged'
  | 'worktreesChanged'
  | 'workspaceMetadataSet'
  | 'workspaceCleanupRunFinished'
  | 'codexHistorySizeChanged'
>

export type WorkspaceChangeNoticesHost = {
  getNotifier(): RuntimeNotifier | null
  emitClientEvent(event: RuntimeClientEvent): void
  getRepos(): Repo[]
  readonly repoScans: Pick<RepoWorktreeScans, 'invalidate' | 'peekListing' | 'pruneUnregistered'>
  invalidateWorktreeListing(): void
  automationsChanged(): void
  projectsChanged(): void
}

/** Tells this host's window and its paired clients that repos or workspaces changed, dropping the stale rows first. */
export class WorkspaceChangeNotices {
  /** Stands in for the window's notifier on a host without one. */
  private desktopSink: CatalogDesktopSink | null = null

  constructor(private readonly host: WorkspaceChangeNoticesHost) {}

  setDesktopSink(sink: CatalogDesktopSink | null): void {
    this.desktopSink = sink
  }

  notifyWorktreesChanged(
    repoId: string,
    options?: {
      invalidateGitScans?: boolean
      sortOrderOnly?: boolean
      sortOrders?: WorktreeSortOrderUpdate[]
    }
  ): void {
    if (options?.invalidateGitScans !== false) {
      runWorktreeChangeInvalidators(repoId)
      if (!options?.sortOrderOnly) {
        markWorktreeCatalogRefreshAnnounced(repoId)
      }
    }
    // Invalidators already ran above when requested; avoid running them a second time in the window notifier.
    const desktop = this.host.getNotifier() ?? this.desktopSink
    desktop?.worktreesChanged(repoId, undefined, { invalidateGitScans: false })
    this.host.emitClientEvent({
      type: 'worktreesChanged',
      repoId,
      ...(options?.sortOrderOnly === true ? { sortOrderOnly: true } : {}),
      ...(options?.sortOrderOnly === true && options.sortOrders
        ? { sortOrders: options.sortOrders }
        : {})
    })
  }

  /** One workspace's metadata, addressed: clients patch that row instead of refetching its repo. Interim transport for the record. */
  publishWorkspaceMetadataSet(set: WorkspaceMetadataSet): void {
    const desktop = this.host.getNotifier() ?? this.desktopSink
    desktop?.workspaceMetadataSet?.(set)
    this.host.emitClientEvent({ type: 'workspaceMetadataSet', ...set })
  }

  notifyReposChanged(): void {
    this.host.repoScans.pruneUnregistered()
    wakeFolderRepoGitUpgradeWatch()
    const desktop = this.host.getNotifier() ?? this.desktopSink
    desktop?.reposChanged()
    this.host.emitClientEvent({ type: 'reposChanged' })
    // Same as the desktop IPC path: repo or nesting changes move the roots the watcher follows.
    scheduleCurrentWorktreeBaseDirectoryWatcherSync()
    // Automation owners are projected from projects, so open lists must re-read them (STA-12812).
    this.notifyAutomationsChanged({ reason: 'definition' })
    // Project-bound bots derive host MCP scope and checklist exclusions from the project's local repos.
    this.host.projectsChanged()
  }

  // Automation/IPC writes need a public stream entry; older clients drop this unknown event without negotiation.
  notifyAutomationsChanged(payload: AutomationsChangedPayload = {}): void {
    this.host.getNotifier()?.automationsChanged?.(payload)
    this.host.emitClientEvent({ type: 'automationsChanged', ...payload })
    this.host.automationsChanged()
  }

  /** The cleanup runner finished a run on this host; clients may toast. */
  notifyWorkspaceCleanupRunFinished(run: WorkspaceCleanupRunFinishedEvent['run']): void {
    const desktop = this.host.getNotifier() ?? this.desktopSink
    desktop?.workspaceCleanupRunFinished?.(run)
    this.host.emitClientEvent({ type: 'workspaceCleanupRunFinished', run })
  }

  /** This host freed Codex history outside a cleanup run; clients showing its size re-read it. */
  notifyCodexHistorySizeChanged(): void {
    const desktop = this.host.getNotifier() ?? this.desktopSink
    desktop?.codexHistorySizeChanged?.()
    this.host.emitClientEvent({ type: 'codexHistorySizeChanged' })
  }

  /** Invalidate the worktree cache and tell the renderer to re-list after an out-of-band branch change so the new name surfaces immediately. */
  notifyBranchRenamed(repoId: string): void {
    this.host.invalidateWorktreeListing()
    this.host.repoScans.invalidate(repoId)
    this.notifyWorktreesChanged(repoId)
  }

  /** Like {@link notifyBranchRenamed} but carries old->new worktree id so the renderer re-keys instead of treating the id change as a deletion. */
  notifyWorktreeFolderRenamed(repoId: string, oldWorktreeId: string, newWorktreeId: string): void {
    this.host.invalidateWorktreeListing()
    this.host.repoScans.invalidate(repoId)
    const desktop = this.host.getNotifier() ?? this.desktopSink
    desktop?.worktreesChanged(repoId, { oldWorktreeId, newWorktreeId })
    markWorktreeCatalogRefreshAnnounced(repoId)
    // Mirror notifyBranchRenamed so in-process onClientEvent listeners also see the rename.
    this.host.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  notifyFolderWorkspaceChanged(): void {
    this.host.invalidateWorktreeListing()
    this.notifyReposChanged()
  }

  // Renderer meta writes skip its notifier after optimistic updates; remote clients still need invalidation.
  notifyWorktreesChangedForRemoteClients(repoId: string): void {
    this.host.invalidateWorktreeListing()
    this.host.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  /** A background removal started or ended; callers invalidate Git scans separately when Git mutated. */
  publishWorktreeRemovalChange(repoId: string): void {
    this.host.invalidateWorktreeListing()
    this.notifyWorktreesChanged(repoId, { invalidateGitScans: false })
  }

  // Catalog changes need fresh Git scans; metadata-only edits do not.
  notifyWorktreeCatalogChangedForRemoteClients(repoId: string): void {
    this.host.repoScans.invalidate(repoId)
    this.publishCatalog(repoId)
  }

  notifyWorktreeHeadsPatchedForRemoteClients(repoId: string): void {
    this.publishCatalog(repoId)
  }

  // Keep freshly scanned rows and patched heads authoritative while clients refetch.
  publishCatalog(repoId: string): void {
    if (this.soleLocalRepo(repoId)) {
      markWorktreeCatalogRefreshAnnounced(repoId)
      this.notifyWorktreesChangedForRemoteClients(repoId)
    }
  }

  /** The base-dir watcher saw index, HEAD or ref moves; `worktreePaths` null means any checkout. */
  notifyGitStatusChangedForRemoteClients(
    repoId: string,
    worktreePaths: readonly string[] | null
  ): void {
    const repo = this.soleLocalRepo(repoId)
    if (!repo) {
      return
    }
    const worktreeIds = worktreePaths && this.listedWorktreeIds(repo, worktreePaths)
    this.host.emitClientEvent({
      type: 'gitStatusChanged',
      repoId,
      ...(worktreeIds && { worktreeIds })
    })
  }

  /** 事件未指明工作树时，仅通知该本地仓库已列出的工作树。 */
  repoWorktreeIds(repoId: string): string[] | null {
    const repo = this.soleLocalRepo(repoId)
    if (!repo) {
      return null
    }
    const listing = this.host.repoScans.peekListing(repo)
    return listing?.worktrees.map((worktree) => composeWorktreeId(repo.id, worktree.path)) ?? null
  }

  // Watcher events carry only a repo id, so one shared with an SSH repo would be owner-blind.
  private soleLocalRepo(repoId: string): Repo | null {
    const matchingRepos = this.host.getRepos().filter((repo) => repo.id === repoId)
    return matchingRepos.length === 1 && !getRepoRoutingConnectionId(matchingRepos[0])
      ? matchingRepos[0]
      : null
  }

  // Ids spelled as clients listed them; an unlisted path may be another spelling of any checkout, so name none.
  private listedWorktreeIds(repo: Repo, paths: readonly string[]): string[] | null {
    const listed = new Map(
      this.host.repoScans
        .peekListing(repo)
        ?.worktrees.map((worktree) => [
          normalizeRuntimePathForComparison(worktree.path),
          worktree.path
        ])
    )
    const ids: string[] = []
    for (const path of paths) {
      const listedPath = listed.get(normalizeRuntimePathForComparison(path))
      if (listedPath === undefined) {
        return null
      }
      ids.push(composeWorktreeId(repo.id, listedPath))
    }
    return ids
  }
}
