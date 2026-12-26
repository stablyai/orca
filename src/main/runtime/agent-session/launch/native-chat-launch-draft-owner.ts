import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalHandleRecord } from '../../terminal/identity/terminal-handle-records'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { PtyPane } from '../../terminal/surface/pty-pane-query'

export type NativeChatLaunchDraftOwnerHost = {
  getHandle(handle: string): TerminalHandleRecord | undefined
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  tabWorkspaceOf(pty: RuntimePtyWorktreeRecord): string
  paneOf(pty: RuntimePtyWorktreeRecord | null | undefined): PtyPane
}

export class NativeChatLaunchDraftOwner {
  constructor(private readonly host: NativeChatLaunchDraftOwnerHost) {}

  /** The tab holding a launch draft and its workspace: a teammate's terminal's is their own list. */
  resolve(handle: string): { tabId: string; worktreeId: string } | null {
    const record = this.host.getHandle(handle)
    if (!record) {
      return null
    }
    const pty = record.ptyId ? this.host.getPty(record.ptyId) : null
    if (!record.tabId.startsWith('pty:')) {
      return {
        tabId: record.tabId,
        worktreeId: pty ? this.host.tabWorkspaceOf(pty) : record.worktreeId
      }
    }
    const pane = this.host.paneOf(pty)
    const tabId =
      pane.tabId && !pane.tabId.startsWith('pty:')
        ? pane.tabId
        : parsePaneKey(pane.paneKey ?? '')?.tabId
    if (!pty || !tabId || tabId.startsWith('pty:')) {
      return null
    }
    return { tabId, worktreeId: this.host.tabWorkspaceOf(pty) }
  }
}
