import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RemoteLayoutSnapshot } from '../../../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  ensureMainLayoutOwner,
  loadedMainLayoutOwner,
  requireMainLayoutOwner
} from '../../../layout-owner/main-layout-owner-slot'
import { OrcaRuntimeWithClosedTabReopen } from '../../session-tabs/reopen/closed-tab-reopen-runtime'
import type * as WorkspaceLayouts from '../surface/workspace-layout-stream'
import type * as Layout from './runtime-layout-apply'
import {
  SwitchOffWorkspaceLayoutStream,
  type WorkspaceLayoutStreamLike
} from './switch-off-workspace-layout-stream'

export abstract class OrcaRuntimeWithWorkspaceLayout extends OrcaRuntimeWithClosedTabReopen {
  private workspaceLayoutStreamInstance: WorkspaceLayoutStreamLike | null = null

  private workspaceLayoutStreamDeps() {
    return {
      store: () => this.store,
      homeHostId: (key: string) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
      liveTitle: (ptyId: string) => this.getTrackedDisplayTitleForPty(ptyId) || null,
      ...this.paneFactSources()
    }
  }

  private ensureWorkspaceLayoutStreamSync(): WorkspaceLayoutStreamLike {
    if (!this.workspaceLayoutStreamInstance) {
      const owner = loadedMainLayoutOwner()
      this.workspaceLayoutStreamInstance =
        ORCA_LAYOUT_OWNER_IS_MAIN || owner
          ? (owner ?? requireMainLayoutOwner()).createWorkspaceLayoutStream(
              this.workspaceLayoutStreamDeps()
            )
          : new SwitchOffWorkspaceLayoutStream(this.workspaceLayoutStreamDeps())
    }
    return this.workspaceLayoutStreamInstance
  }

  async ensureWorkspaceLayoutStream(): Promise<WorkspaceLayoutStreamLike> {
    if (!this.workspaceLayoutStreamInstance) {
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        const bundle = await ensureMainLayoutOwner()
        this.workspaceLayoutStreamInstance ??= bundle.createWorkspaceLayoutStream(
          this.workspaceLayoutStreamDeps()
        )
      } else {
        return this.ensureWorkspaceLayoutStreamSync()
      }
    }
    return this.workspaceLayoutStreamInstance
  }

  protected markPaneLiveTitlesDirty(ref: string): void {
    this.workspaceLayoutStreamInstance?.markLiveTitlesDirty(ref)
  }

  /** Read-only layout stream; layout.subscribe is not advertised yet. */
  subscribeWorkspaceLayouts(
    listener: Parameters<WorkspaceLayouts.WorkspaceLayoutStream['subscribe']>[0]
  ): ReturnType<WorkspaceLayouts.WorkspaceLayoutStream['subscribe']> {
    return this.ensureWorkspaceLayoutStreamSync().subscribe(listener)
  }

  /** Current main-owned layout projection, independent of window availability. */
  get workspaceLayoutReads(): WorkspaceLayouts.WorkspaceLayoutReads {
    return this.ensureWorkspaceLayoutStreamSync()
  }

  /** Apply a window command to the partitions that hold its tab. */
  async applyLayoutCommand(
    command: Layout.WindowLayoutCommand,
    run?: Pick<Layout.LayoutCommandRunOptions, 'admit' | 'visibility'>
  ): Promise<LayoutApplyReply> {
    const { applyWindowLayoutCommand, rekeyMovedPaneOwners } = await ensureMainLayoutOwner()
    // Wait for live terminal placement before creating the first workspace surface.
    const placing = this.livePlacementSettledFor(command)
    const apply = (): Promise<LayoutApplyReply> =>
      applyWindowLayoutCommand(
        this.requireStore(),
        (worktreeId, tabId) =>
          tabId !== null
            ? this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId)
            : [this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId) ?? []].flat(),
        command,
        (move) => rekeyMovedPaneOwners(this, move),
        { ...this.layoutCommandRun(command), ...run }
      )
    // Order sleep/wake after previously accepted hook statuses.
    return this.answerLayoutWrite(() =>
      ORCA_LAYOUT_OWNER_IS_MAIN && ['sleep', 'wake'].includes(command.type)
        ? this.inResumeRecordOrder(apply)
        : this.recordingLayoutClose(command, () => placing?.then(apply) ?? apply())
    )
  }

  /** Answers a layout-changing request once the writes it queued commit, naming the frame that shows them. */
  answerLayoutWrite<T extends object>(
    request: () => Promise<T>
  ): Promise<T & { frameSeq: number }> {
    const stream =
      this.workspaceLayoutStreamInstance ??
      (ORCA_LAYOUT_OWNER_IS_MAIN && loadedMainLayoutOwner()
        ? this.ensureWorkspaceLayoutStreamSync()
        : null)
    if (!stream) {
      return request().then((result) => ({ ...result, frameSeq: 0 }))
    }
    return stream.replyAfterCommit(request)
  }

  /** Display-only copies of paired-server layouts. */
  getRemoteLayoutSnapshots(
    environmentIds?: ReadonlySet<string>
  ): Record<string, RemoteLayoutSnapshot> {
    return this.store?.getRemoteLayoutSnapshots?.(environmentIds) ?? {}
  }
}
