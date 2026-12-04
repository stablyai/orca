import { RuntimeRpcCallError, unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import * as pendingInitialOpen from '@/components/browser-pane/stream-remote/remote-browser-initial-open'
import { browserCreateErrorForLog } from './web-runtime-browser-create-failure-code'
import { StagedWebRuntimeBrowserTabCancelledError } from './web-runtime-browser-tab-staging'
import type {
  CreateWebRuntimeSessionBrowserTabArgs,
  WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'

export function assertCurrentNavigationRequest(args: CreateWebRuntimeSessionBrowserTabArgs): void {
  if (args.waitForInitialNavigation && args.isCurrentRequest?.() === false) {
    throw new StagedWebRuntimeBrowserTabCancelledError()
  }
}

export async function finishCreatedBrowserNavigation(
  args: CreateWebRuntimeSessionBrowserTabArgs,
  navigation: ReturnType<typeof navigateCreatedWebRuntimeBrowserTab>
): Promise<void> {
  const failure = await navigation
  assertCurrentNavigationRequest(args)
  // A lost response leaves the navigation in flight on the host. The tab is still usable.
  if (
    failure &&
    !(failure.error instanceof RuntimeRpcCallError && failure.error.code === 'runtime_timeout')
  ) {
    throw failure.error
  }
}

/** The owner-pinned goto that follows a blank create; its answer settles the staged page's initial open. */
export function navigateCreatedWebRuntimeBrowserTab(
  context: WebRuntimeBrowserCreationContext,
  args: CreateWebRuntimeSessionBrowserTabArgs,
  browserPageId: string,
  stagedPageId: string | undefined
): Promise<{ error: unknown } | undefined> | undefined {
  const goto = context
    .callEnvironment({
      method: 'browser.goto',
      params: {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        page: browserPageId,
        url: args.url
      },
      // Allow the host's 30-second navigation deadline plus time for the reply.
      timeoutMs: args.waitForInitialNavigation ? 45_000 : 15_000
    })
    .then((response) => unwrapRuntimeRpcResult(response))
  const initialOpen = pendingInitialOpen.followRemoteBrowserInitialOpenGoto(stagedPageId, goto)
  if (args.waitForInitialNavigation) {
    return initialOpen.then(
      () => undefined,
      (error: unknown) => ({ error })
    )
  }
  void initialOpen.catch((error) => {
    console.warn(
      '[web-runtime-session] created browser tab navigation failed:',
      browserCreateErrorForLog(args.failureLogMode, error)
    )
  })
}
