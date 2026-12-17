import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { assertRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { getRuntimeBrowserUnavailableMessage } from '../workspace/creation/surface-policy/client-creation-action-policy'
import { markSettledRemoteBrowserInitialOpen } from '@/components/browser-pane/stream-remote/remote-browser-initial-open'
import type { useAppStore } from '@/store/index'

type AppActions = ReturnType<typeof useAppStore.getState>

/** Opens a port in a page the runtime streams, adopting the tab the host created under a local page id. */
export async function openWorkspacePortInStreamedBrowser(args: {
  environmentId: string
  worktreeId: string
  url: string
  createBrowserTab: AppActions['createBrowserTab']
  setRemoteBrowserPageHandle: AppActions['setRemoteBrowserPageHandle']
}): Promise<void> {
  const target = { kind: 'environment', environmentId: args.environmentId } as const
  await assertRuntimeEnvironmentCapability(
    args.environmentId,
    BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
    getRuntimeBrowserUnavailableMessage()
  )
  const remotePage = await callRuntimeRpc<{ browserPageId: string }>(
    target,
    'browser.tabCreate',
    { worktree: toRuntimeWorktreeSelector(args.worktreeId), url: args.url },
    { timeoutMs: 30_000 }
  )
  const browserPageId = createBrowserUuid()
  args.createBrowserTab(args.worktreeId, args.url, {
    activate: true,
    executionHostId: toRuntimeExecutionHostId(args.environmentId),
    browserRuntimeEnvironmentId: args.environmentId,
    browserPageId
  })
  args.setRemoteBrowserPageHandle(browserPageId, {
    environmentId: args.environmentId,
    remotePageId: remotePage.browserPageId
  })
  // The host answered tabCreate before its first load commits; its blank first reports are not a New Tab.
  markSettledRemoteBrowserInitialOpen(browserPageId, args.url)
}
