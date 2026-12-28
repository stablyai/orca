import { forgetFailedAgentLaunches } from '../../agent-launch/agent-launch-pane-attachment'
import type { RuntimeKey } from '../construction/runtime-key'
import { deleteRemovedOwnerBrowserProfile } from '../browser-host/profiles/managed-browser-profile-removal'
import { teardownStops } from '../workspaces/removal/owned-session-teardown-policy'
import { closeClientHostedBrowserPagesForWorktree } from '../workspaces/removal/worktree-browser-client-page-close'
import type { RuntimeBrowserPart } from './runtime-browser-part'

/** Every removal has stopped the PTYs and chats by now; a headless page would outlive the workspace. */
export function releaseRemovedWorkspacePages(
  key: RuntimeKey,
  browser: Pick<
    RuntimeBrowserPart,
    'browserHostBindings' | 'edgeCommands' | 'hostLeases' | 'retireRuntimeOwnedBrowserSessionTab'
  >,
  worktreeId: string,
  entryPoint: 'worktree-removal' | 'folder-removal' | 'project-removal'
): void {
  if (teardownStops(entryPoint, 'launch')) {
    forgetFailedAgentLaunches(worktreeId, null)
  }
  if (teardownStops(entryPoint, 'emulator')) {
    void browser.edgeCommands.releaseRemovedWorkspaceEmulator(worktreeId).catch((error) => {
      console.warn('[emulator] Could not release the removed workspace session:', error)
    })
  }
  if (!teardownStops(entryPoint, 'host-browser')) {
    return
  }
  const { offscreenBackend, agentBridge } = browser.browserHostBindings
  const tabs = offscreenBackend ? (agentBridge?.tabList?.(worktreeId).tabs ?? []) : []
  for (const tab of tabs) {
    void offscreenBackend?.closeTab(tab.browserPageId).catch(() => {})
  }
  closeClientHostedBrowserPagesForWorktree(key, browser, worktreeId)
  deleteRemovedOwnerBrowserProfile({ kind: 'worktree', id: worktreeId })
}
