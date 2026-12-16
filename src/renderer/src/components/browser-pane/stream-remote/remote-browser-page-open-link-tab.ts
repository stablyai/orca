import { useAppStore } from '@/store/index'
import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser/workspace/browser-workspace-source-resolution'
import type { RemoteBrowserPaneNotice } from './remote-browser-page-input-model'

export function openRemoteBrowserLinkInNewTab({
  url,
  activate,
  browserPageId,
  worktreeId,
  runtimeEnvironmentId,
  isCurrentRequest,
  setPaneNotice
}: {
  url: string
  activate: boolean
  browserPageId: string
  worktreeId: string
  runtimeEnvironmentId: string
  isCurrentRequest?: () => boolean
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}): void {
  const sourceUnifiedTab = resolveBrowserSourceUnifiedTab(
    useAppStore.getState(),
    browserPageId,
    worktreeId
  )
  void openWorkspaceBrowserTab({
    workspaceId: worktreeId,
    url,
    ...(sourceUnifiedTab ? { afterTabId: sourceUnifiedTab.id } : {}),
    focusOnCreate: activate,
    selectWorktree: false,
    intent: { kind: 'url' },
    expectedRuntimeEnvironmentId: runtimeEnvironmentId,
    placementPreference: 'server',
    isCurrentRequest
  }).catch((error) => {
    // A tab a newer Jira open stopped is not a failure.
    if (isCurrentRequest?.() === false) {
      return
    }
    setPaneNotice({
      kind: 'direct',
      text: error instanceof Error ? error.message : String(error)
    })
  })
}
