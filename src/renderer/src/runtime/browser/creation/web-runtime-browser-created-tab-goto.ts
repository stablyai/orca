import { RuntimeRpcCallError, unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import * as pendingInitialOpen from '@/components/browser-pane/stream-remote/remote-browser-initial-open'
import { browserCreateErrorForLog } from './web-runtime-browser-create-failure-code'
import { WebRuntimeBrowserCreateCancelledError } from './web-runtime-browser-create-cancellation'
import type {
  CreateWebRuntimeSessionBrowserTabArgs,
  WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'

export function assertCurrentNavigationRequest(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  closeSignal?: AbortSignal
): void {
  closeSignal?.throwIfAborted()
  if (args.initialNavigationSignal?.aborted || args.isCurrentRequest?.() === false) {
    throw new WebRuntimeBrowserCreateCancelledError()
  }
}

export async function finishCreatedBrowserNavigation(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  context: WebRuntimeBrowserCreationContext,
  browserPageId: string,
  stagedPageId: string | undefined,
  closeSignal: AbortSignal
): Promise<void> {
  if (!args.initialNavigationSignal) {
    return
  }
  const signal = AbortSignal.any([args.initialNavigationSignal, closeSignal])
  assertCurrentNavigationRequest(args, closeSignal)
  let onAbort: () => void = () => {}
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new WebRuntimeBrowserCreateCancelledError())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const navigation = navigateCreatedWebRuntimeBrowserTab(
      context,
      args,
      browserPageId,
      stagedPageId
    )
    await Promise.race([navigation, cancelled])
    assertCurrentNavigationRequest(args, closeSignal)
  } catch (error) {
    assertCurrentNavigationRequest(args, closeSignal)
    // A lost response can leave a usable tab. A reported navigation failure can be cleaned up.
    if (!(error instanceof RuntimeRpcCallError && error.code === 'runtime_timeout')) {
      throw error
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** The owner-pinned goto that follows a blank create; its answer settles the staged page's initial open. */
export function navigateCreatedWebRuntimeBrowserTab(
  context: WebRuntimeBrowserCreationContext,
  args: CreateWebRuntimeSessionBrowserTabArgs,
  browserPageId: string,
  stagedPageId: string | undefined
): Promise<unknown> {
  const goto = context
    .callEnvironment({
      method: 'browser.goto',
      params: {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        page: browserPageId,
        url: args.url
      },
      // Allow the host's 30-second navigation deadline plus time for the reply.
      timeoutMs: args.initialNavigationSignal ? 45_000 : 15_000
    })
    .then((response) => unwrapRuntimeRpcResult(response))
  const initialOpen = pendingInitialOpen.followRemoteBrowserInitialOpenGoto(stagedPageId, goto)
  if (!args.initialNavigationSignal) {
    void initialOpen.catch((error) => {
      console.warn(
        '[web-runtime-session] created browser tab navigation failed:',
        browserCreateErrorForLog(args.failureLogMode, error)
      )
    })
  }
  return initialOpen
}
