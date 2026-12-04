import { RuntimeRpcCallError, unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import * as pendingInitialOpen from '@/components/browser-pane/stream-remote/remote-browser-initial-open'
import { browserCreateErrorForLog } from './web-runtime-browser-create-failure-code'
import { StagedWebRuntimeBrowserTabCancelledError } from './web-runtime-browser-tab-staging'
import type {
  CreateWebRuntimeSessionBrowserTabArgs,
  WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'

export function assertCurrentNavigationRequest(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  options?: { beforeDispatch?: boolean }
): void {
  if (args.initialNavigationSignal?.aborted || args.isCurrentRequest?.() === false) {
    throw new StagedWebRuntimeBrowserTabCancelledError()
  }
  // Preparation can outlive the click's owner or request; recheck before the create is sent.
  if (options?.beforeDispatch && args.admitDispatch && !args.admitDispatch()) {
    throw new Error('browser link dispatch no longer admitted')
  }
}

export async function finishCreatedBrowserNavigation(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  context: WebRuntimeBrowserCreationContext,
  browserPageId: string,
  stagedPageId: string | undefined
): Promise<void> {
  const signal = args.initialNavigationSignal
  if (!signal) {
    return
  }
  assertCurrentNavigationRequest(args)
  const navigation = navigateCreatedWebRuntimeBrowserTab(context, args, browserPageId, stagedPageId)
  let onAbort: () => void = () => {}
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new StagedWebRuntimeBrowserTabCancelledError())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([navigation, cancelled])
    assertCurrentNavigationRequest(args)
  } catch (error) {
    assertCurrentNavigationRequest(args)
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
