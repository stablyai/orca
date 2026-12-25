import type {
  DefaultTerminalTab,
  LayoutApplyReply
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

export type ProvisionedTabLayoutHost = {
  applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  hasAuthoritativeWindow(): boolean
  applyHeadlessTabProps(
    worktreeId: string,
    tabId: string,
    props: { title?: string; customTitle?: string | null; color?: string }
  ): void
  getLivePty(handle: string): RuntimePtyWorktreeRecord | undefined
  tabIdOf(pty: RuntimePtyWorktreeRecord | undefined): string | null
  getLiveLeaf(handle: string): { worktreeId: string; tabId: string }
}

function applied(reply: LayoutApplyReply): boolean {
  if (!reply.ok) {
    console.warn('[worktree-create] main refused a default tab write:', reply.code)
  }
  return reply.ok
}

/** Writes a new workspace's default tabs into main's layout, window or none. */
export class ProvisionedTabLayout {
  constructor(private readonly host: ProvisionedTabLayoutHost) {}

  async setTitle(handle: string, title: string): Promise<void> {
    const { worktreeId, tabId } = this.locate(handle)
    const ok = applied(
      await this.host.applyLayoutCommand({
        type: 'renameTab',
        workspace: worktreeId,
        tabId,
        kind: 'custom',
        title
      })
    )
    // The window draws the title from main's frame; a headless phone still reads its snapshot.
    if (ok && !this.host.hasAuthoritativeWindow()) {
      this.host.applyHeadlessTabProps(worktreeId, tabId, {
        title,
        customTitle: title.trim() || null
      })
    }
  }

  async setColor(handle: string, color: string): Promise<void> {
    const { worktreeId, tabId } = this.locate(handle)
    const ok = applied(
      await this.host.applyLayoutCommand({
        type: 'setTabProps',
        workspace: worktreeId,
        tabId,
        color
      })
    )
    if (ok && !this.host.hasAuthoritativeWindow()) {
      this.host.applyHeadlessTabProps(worktreeId, tabId, { color })
    }
  }

  /** The tabs main made; none when the workspace already had them; null when main refused. */
  async applyDefaults(worktreeId: string, tabs: DefaultTerminalTab[]) {
    const reply = await this.host.applyLayoutCommand({
      type: 'applyDefaultTabs',
      workspace: worktreeId,
      tabs
    })
    return applied(reply) && reply.ok ? (reply.result.createdTabs ?? []) : null
  }

  private locate(handle: string): { worktreeId: string; tabId: string } {
    const pty = this.host.getLivePty(handle)
    const recordedTabId = this.host.tabIdOf(pty)
    if (pty && recordedTabId) {
      return { worktreeId: pty.worktreeId, tabId: recordedTabId }
    }
    // After graph adoption the handle names the window leaf, not the original runtime PTY.
    const leaf = this.host.getLiveLeaf(handle)
    return { worktreeId: leaf.worktreeId, tabId: leaf.tabId }
  }
}
