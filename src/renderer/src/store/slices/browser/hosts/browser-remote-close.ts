import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isBrowserPageDefinitivelyGone } from '@/runtime/browser/closing/client-hosted-browser-close-intent-replay'
import { isDurableClientHostedBrowserHandle } from '@/runtime/browser/closing/client-hosted-browser-close-intents'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import type { PendingClientHostedBrowserClose } from '@/runtime/browser/closing/client-hosted-browser-close-intents'
import type { RemoteBrowserPageHandle } from '../browser-slice-contract'
import { recordWebRuntimeBrowserCreateUserClose } from '@/runtime/browser/creation/web-runtime-browser-create-cancellation'

export function closeRemoteBrowserPageInOwningEnvironment(
  worktreeId: string,
  handle: RemoteBrowserPageHandle,
  // Inject recorder callback: module scope runs while its owning slice is still being defined.
  recordCloseIntents: (closes: readonly PendingClientHostedBrowserClose[]) => void
): void {
  // An explicit user close is the only event that may cancel an in-flight create of this page.
  recordWebRuntimeBrowserCreateUserClose({
    environmentId: handle.environmentId,
    worktreeId,
    remotePageId: handle.remotePageId
  })
  const target: RuntimeClientTarget = { kind: 'environment', environmentId: handle.environmentId }
  void callRuntimeRpc(
    target,
    'browser.tabClose',
    { worktree: toRuntimeWorktreeSelector(worktreeId), page: handle.remotePageId },
    { timeoutMs: 15_000 }
  ).catch((error) => {
    // Persist undelivered close for reconnect because runtime persists client-hosted pages. Definitive page-unknown proves nothing can resurrect.
    if (!isDurableClientHostedBrowserHandle(handle) || isBrowserPageDefinitivelyGone(error)) {
      return
    }
    recordCloseIntents([
      { environmentId: handle.environmentId, browserPageId: handle.remotePageId, worktreeId }
    ])
  })
}
