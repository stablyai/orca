import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import * as pendingInitialOpen from '@/components/browser-pane/stream-remote/remote-browser-initial-open'
import { browserCreateErrorForLog } from './web-runtime-browser-create-failure-code'
import type {
  CreateWebRuntimeSessionBrowserTabArgs,
  WebRuntimeBrowserCreationContext
} from './web-runtime-browser-creation-context'

/** The owner-pinned goto that follows a blank create; its answer settles the staged page's initial open. */
export function navigateCreatedWebRuntimeBrowserTab(
  context: WebRuntimeBrowserCreationContext,
  args: CreateWebRuntimeSessionBrowserTabArgs,
  browserPageId: string,
  stagedPageId: string | undefined
): void {
  const goto = context
    .callEnvironment({
      method: 'browser.goto',
      params: {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        page: browserPageId,
        url: args.url
      },
      timeoutMs: 15_000
    })
    .then((response) => unwrapRuntimeRpcResult(response))
  void pendingInitialOpen.followRemoteBrowserInitialOpenGoto(stagedPageId, goto).catch((error) => {
    console.warn(
      '[web-runtime-session] created browser tab navigation failed:',
      browserCreateErrorForLog(args.failureLogMode, error)
    )
  })
}
