import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId
} from '#shared/workspace-layout/terminal-surface-id'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { sendToServerMain } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { isRemoteClientLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { useAppStore } from '@/store/index'
import type { AccountRestartAgent } from '@/store/terminals/terminal-contracts'

/** Has the host restart a pane this window only mirrors, since reconnecting would find the old
 *  terminal still running. The pane follows the host's new terminal. False: not such a pane. */
export function restartsMirroredPaneOnHost(
  ptyId: string,
  { worktreeId, tabId, leafId }: { worktreeId: string; tabId: string; leafId: string },
  agent: AccountRestartAgent
): boolean {
  const environmentId = getRemoteRuntimePtyEnvironmentId(ptyId)
  if (
    !environmentId ||
    !isWebTerminalSurfaceTabId(tabId) ||
    isRemoteClientLayoutWorkspace(environmentId, worktreeId)
  ) {
    return false
  }
  const hostTabId = toHostSessionTabId(tabId)
  sendToServerMain(
    environmentId,
    worktreeId,
    {
      type: 'restartPane',
      tabId: hostTabId,
      paneKey: makePaneKey(hostTabId, leafId),
      ...(agent === 'claude' ? {} : { launchAgent: agent })
    },
    (reply) => {
      const state = useAppStore.getState()
      const settle = reply?.ok ? state.clearCodexRestartNotice : state.reopenCodexRestartPrompt
      settle(ptyId)
      // The notice follows the pane when it binds the new terminal before this reply.
      const boundPtyId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]
      if (boundPtyId && boundPtyId !== ptyId) {
        settle(boundPtyId)
      }
    }
  )
  return true
}
