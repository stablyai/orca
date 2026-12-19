import { markWorktreeCatalogRefreshAnnounced } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { RuntimeWorktreeLifecycleEvent } from '../lifecycle/worktree-lifecycle-event'
import type { AutomationsChangedPayload } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { WorkspaceCleanupRunFinishedEvent } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../../../ipc/worktrees/creation/worktree-base-directory-watcher'
import { wakeFolderRepoGitUpgradeWatch } from '../../../ipc/worktrees/listing/folder-repo-git-upgrade-wake'
import { runWorktreeChangeInvalidators } from '../../../ipc/worktrees/listing/worktree-change-invalidators'
import type { WorktreeSortOrderUpdate } from '../../../../shared/worktree/metadata/sort-order-update'
import type { WorkspaceMetadataSet } from '../../../../shared/worktree/metadata/workspace-metadata-set'
import { NativeChatLaunchDraftOwner } from '../../agent-session/launch/native-chat-launch-draft-owner'
import type { AutomationRunFinishedNotice } from '../../../automations/run-history/run-writer'

type CatalogDesktopSink = Pick<
  RuntimeNotifier,
  'reposChanged' | 'worktreesChanged' | 'workspaceMetadataSet' | 'workspaceCleanupRunFinished'
>

export abstract class RuntimeWorkspaceChangeEvents extends NativeChatLaunchDraftOwner {
  private readonly automationRunFinishedListeners = new Set<
    (event: AutomationRunFinishedNotice) => void
  >()

  protected abstract pruneUnregisteredWorktreeScans(): void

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
    const desktop = this.notifier ?? this.catalogDesktopSink
    desktop?.worktreesChanged(repoId, undefined, { invalidateGitScans: false })
    this.emitClientEvent({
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
    const desktop = this.notifier ?? this.catalogDesktopSink
    desktop?.workspaceMetadataSet?.(set)
    this.emitClientEvent({ type: 'workspaceMetadataSet', ...set })
  }

  /** Unlike coarse repoId-only changes, lifecycle events name the workspace; removals resolve only id/path before teardown. */
  onWorktreeLifecycle(listener: (event: RuntimeWorktreeLifecycleEvent) => void): () => void {
    return this.worktreeLifecycleEvents.on(listener)
  }

  protected emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void {
    this.worktreeLifecycleEvents.emit(event)
  }

  protected catalogDesktopSink: CatalogDesktopSink | null = null

  setCatalogDesktopSink(sink: CatalogDesktopSink | null): void {
    this.catalogDesktopSink = sink
  }

  protected notifyReposChanged(): void {
    this.pruneUnregisteredWorktreeScans()
    wakeFolderRepoGitUpgradeWatch()
    const desktop = this.notifier ?? this.catalogDesktopSink
    desktop?.reposChanged()
    this.emitClientEvent({ type: 'reposChanged' })
    // Same as the desktop IPC path: repo or nesting changes move the roots the watcher follows.
    scheduleCurrentWorktreeBaseDirectoryWatcherSync()
    // Automation owners are projected from projects, so open lists must re-read them (STA-12812).
    this.notifyAutomationsChanged({ reason: 'definition' })
    // Project-bound bots derive host MCP scope and checklist exclusions from the project's local repos.
    this.notifyProjectBoundBotMcpScopesChanged()
  }

  // Automation/IPC writes need a public stream entry; older clients drop this unknown event without negotiation.
  notifyAutomationsChanged(payload: AutomationsChangedPayload = {}): void {
    this.notifier?.automationsChanged?.(payload)
    this.emitClientEvent({ type: 'automationsChanged', ...payload })
    this.botChangeNotices.changed({ kinds: ['automations'] })
  }

  onAutomationRunFinished(listener: (event: AutomationRunFinishedNotice) => void): () => void {
    this.automationRunFinishedListeners.add(listener)
    return () => {
      this.automationRunFinishedListeners.delete(listener)
    }
  }

  notifyAutomationRunFinished(event: AutomationRunFinishedNotice): void {
    for (const listener of Array.from(this.automationRunFinishedListeners)) {
      try {
        listener(event)
      } catch (error) {
        console.warn('[runtime] automation run finished listener failed:', error)
      }
    }
  }

  /** The cleanup runner finished a run on this host; clients may toast. */
  notifyWorkspaceCleanupRunFinished(run: WorkspaceCleanupRunFinishedEvent['run']): void {
    const desktop = this.notifier ?? this.catalogDesktopSink
    desktop?.workspaceCleanupRunFinished?.(run)
    this.emitClientEvent({ type: 'workspaceCleanupRunFinished', run })
  }
}
