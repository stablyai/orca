import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { closeRemoteBrowserPageWithIntent } from '@/runtime/browser/closing/client-hosted-browser-close-intent-replay'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { hostKeyFingerprintForEnvironment } from '@/runtime/browser/closing/client-hosted-browser-close-intents'
import { deferWebRuntimeBrowserCloseForWorktreeShutdown } from '@/runtime/browser/creation/web-runtime-browser-create-cancellation'
import type {
  BrowserSlice,
  BrowserSliceGet,
  RemoteBrowserPageHandle
} from '../browser-slice-contract'

export function deferredRemoteBrowserClosePageIds(
  state: Pick<BrowserSlice, 'browserPagesByWorkspace' | 'remoteBrowserPageHandlesByPageId'>,
  workspaceId: string
): ReadonlySet<string> {
  const deferred = new Set<string>()
  for (const page of state.browserPagesByWorkspace[workspaceId] ?? []) {
    const handle = state.remoteBrowserPageHandlesByPageId[page.id]
    if (handle && deferWebRuntimeBrowserCloseForWorktreeShutdown(page.worktreeId, handle)) {
      deferred.add(page.id)
    }
  }
  return deferred
}

export function closeRemoteBrowserPageInOwningEnvironment(
  worktreeId: string,
  handle: RemoteBrowserPageHandle,
  get: BrowserSliceGet
): void {
  const target: RuntimeClientTarget = { kind: 'environment', environmentId: handle.environmentId }
  const hostKeyFingerprint = hostKeyFingerprintForEnvironment(get(), handle.environmentId)
  void closeRemoteBrowserPageWithIntent(
    {
      environmentId: handle.environmentId,
      worktreeId,
      browserPageId: handle.remotePageId,
      pairingRevision: getRuntimeEnvironmentRevision(handle.environmentId),
      ...(hostKeyFingerprint ? { hostKeyFingerprint } : {})
    },
    () => handle,
    get,
    () =>
      callRuntimeRpc(
        target,
        'browser.tabClose',
        { worktree: toRuntimeWorktreeSelector(worktreeId), page: handle.remotePageId },
        { timeoutMs: 15_000 }
      )
  ).catch(() => {})
}
