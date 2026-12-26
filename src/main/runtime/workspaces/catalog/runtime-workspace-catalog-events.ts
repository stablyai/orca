import { markWorktreeCatalogRefreshAnnounced } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { onMcpHostListSignInChanged } from '../../../mcp-servers/mcp-host-list-sign-in'
import { RuntimeWorkspaceNavigation } from '../startup/runtime-workspace-navigation'
// Keeps the host list's epoch following sign-ins while chat MCP launch code stays lazy.
import '../../../mcp-servers/mcp-host-list-epoch-sync'
import { noteMcpHostListChanged } from '../../../mcp-servers/mcp-host-list-changes'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { PullRequestChange } from '../../../github/pull-requests/refresh/pull-request-changed-events'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimeWorkspaceChangeEvents } from './runtime-workspace-change-events'

export abstract class RuntimeWorkspaceCatalogEvents extends RuntimeWorkspaceChangeEvents {
  protected readonly workspaceNavigation = new RuntimeWorkspaceNavigation({
    getNotifier: () => this.notifier,
    emitClientEvent: (event) => this.emitClientEvent(event)
  })

  /** Invalidate the worktree cache and tell the renderer to re-list after an out-of-band branch change so the new name surfaces immediately. */
  notifyBranchRenamed(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
    this.notifyWorktreesChanged(repoId)
  }

  /** Like {@link notifyBranchRenamed} but carries old->new worktree id so the renderer re-keys instead of treating the id change as a deletion. */
  notifyWorktreeFolderRenamed(repoId: string, oldWorktreeId: string, newWorktreeId: string): void {
    this.clientSessionTabSelections.migrateWorktree(oldWorktreeId, newWorktreeId)
    this.invalidateResolvedWorktreeCache()
    this.invalidateWorktreeScanCacheForRepo(repoId)
    const desktop = this.notifier ?? this.catalogDesktopSink
    desktop?.worktreesChanged(repoId, { oldWorktreeId, newWorktreeId })
    markWorktreeCatalogRefreshAnnounced(repoId)
    // Mirror notifyBranchRenamed so in-process onClientEvent listeners also see the rename.
    this.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  notifyFolderWorkspaceChanged(): void {
    this.invalidateResolvedWorktreeCache()
    this.notifyReposChanged()
  }

  // Renderer meta writes skip its notifier after optimistic updates; remote clients still need invalidation.
  notifyWorktreesChangedForRemoteClients(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.emitClientEvent({ type: 'worktreesChanged', repoId })
  }

  /** A background removal started or ended; callers invalidate Git scans separately when Git mutated. */
  publishWorktreeRemovalChange(repoId: string): void {
    this.invalidateResolvedWorktreeCache()
    this.notifyWorktreesChanged(repoId, { invalidateGitScans: false })
  }

  // Catalog changes need fresh Git scans; metadata-only edits do not.
  notifyWorktreeCatalogChangedForRemoteClients(repoId: string): void {
    this.invalidateWorktreeScanCacheForRepo(repoId)
    this.notifyPublishedCatalog(repoId)
  }

  notifyWorktreeHeadsPatchedForRemoteClients(repoId: string): void {
    this.notifyPublishedCatalog(repoId)
  }

  // Keep freshly scanned rows and patched heads authoritative while clients refetch.
  protected notifyPublishedCatalog(repoId: string): void {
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
    this.emitClientEvent({ type: 'gitStatusChanged', repoId, ...(worktreeIds && { worktreeIds }) })
  }

  /** 事件未指明工作树时，仅通知该本地仓库已列出的工作树。 */
  repoWorktreeIds(repoId: string): string[] | null {
    const repo = this.soleLocalRepo(repoId)
    if (!repo) {
      return null
    }
    const listing = this.repoScans.peekListing(repo)
    return listing?.worktrees.map((worktree) => composeWorktreeId(repo.id, worktree.path)) ?? null
  }

  // Watcher events carry only a repo id, so one shared with an SSH repo would be owner-blind.
  private soleLocalRepo(repoId: string): Repo | null {
    const matchingRepos = this.store?.getRepos().filter((repo) => repo.id === repoId) ?? []
    return matchingRepos.length === 1 && !getRepoRoutingConnectionId(matchingRepos[0])
      ? matchingRepos[0]
      : null
  }

  // Ids spelled as clients listed them; an unlisted path may be another spelling of any checkout, so name none.
  private listedWorktreeIds(repo: Repo, paths: readonly string[]): string[] | null {
    const listed = new Map(
      this.repoScans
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

  // Host repo IPC bypasses runtime methods; invalidate paired clients without duplicating local repos:changed (#11994).
  notifyReposChangedForRemoteClients(): void {
    this.emitClientEvent({ type: 'reposChanged' })
  }

  // The PR coordinator is fed by desktop IPC, so its refreshes reach paired clients only through here.
  notifyPullRequestChangedForRemoteClients(change: PullRequestChange): void {
    this.emitClientEvent({ type: 'pullRequestChanged', ...change })
  }

  // A sign-in finishing, failing to start or getting lost changes a row outside mcpServers.* calls.
  protected readonly stopMcpServerSignInWatch = onMcpHostListSignInChanged((meta) =>
    this.notifyMcpServersChanged(meta)
  )

  /** This host's MCP server list changed; its windows and every other client re-read it. */
  notifyMcpServersChanged(meta?: { displayOnly?: boolean }): void {
    if (!meta?.displayOnly) {
      noteMcpHostListChanged()
    }
    this.notifier?.mcpServersChanged?.()
    this.emitClientEvent({ type: 'mcpServersChanged' })
  }

  /** Non-throwing store read for fallback RPC paths that must degrade to null when store-less. */
  peekStore(): RuntimeStore | null {
    return this.store
  }

  /** What mobileRelay.hosts.list answers changed. */
  notifyRelayHostsChanged(): void {
    this.emitClientEvent({ type: 'relayHostsChanged' })
  }

  /** A relayed server's agent rows changed. */
  notifyRelayHostRowsChanged(hostId: `runtime:${string}`): void {
    this.emitClientEvent({ type: 'relayHostRowsChanged', hostId })
  }
}
