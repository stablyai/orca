import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  listClientHostedBrowserCloseIntents,
  type ClientHostedBrowserCloseIntentsByEnvironment
} from './client-hosted-browser-close-intents'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS } from '../../../../../shared/workspace-session/client-hosted-browser-close-intent'

const REPLAY_TIMEOUT_MS = 15_000

/**
 * Codes that mean the runtime has definitively forgotten the page rather than failed to answer.
 * `browser_no_tab` is included because a runtime with no browser session at all cannot be holding
 * this page either; anything else is a "not now" and the intent has to survive for the next try.
 */
const PAGE_UNKNOWN_CODES = ['browser_tab_not_found', 'browser_no_tab', 'selector_not_found']

/** True when a failed close means the runtime has definitively forgotten the page — nothing left
 *  to resurrect, so no intent should be recorded or kept. Anything else is a "not now". */
export function isBrowserPageDefinitivelyGone(error: unknown): boolean {
  return PAGE_UNKNOWN_CODES.some((code) => hasRuntimeRpcErrorCode(error, code))
}

const replayingEnvironmentIds = new Set<string>()

export type ClientHostedBrowserCloseIntentReplayStore = {
  clientHostedBrowserCloseIntentsByEnvironment: ClientHostedBrowserCloseIntentsByEnvironment
  clearClientHostedBrowserCloseIntents: (
    environmentId: string,
    browserPageIds: readonly string[]
  ) => void
}

/** Replay ordinary browser.tabClose for old-runtime compatibility. Clear on success/definitive unknown; transport failure proves no absence, so retain intent. */
export async function replayClientHostedBrowserCloseIntents(
  environmentId: string,
  // Inject instead of importing the store; this runs from slices and an import cycle leaves factories undefined.
  store: ClientHostedBrowserCloseIntentReplayStore
): Promise<void> {
  const trimmed = environmentId.trim()
  if (!trimmed || replayingEnvironmentIds.has(trimmed)) {
    return
  }
  const intents = listClientHostedBrowserCloseIntents(
    store.clientHostedBrowserCloseIntentsByEnvironment,
    trimmed
  )
  if (intents.length === 0) {
    return
  }
  replayingEnvironmentIds.add(trimmed)
  try {
    const now = Date.now()
    const settled: string[] = []
    // Past the give-up bound the intent is dropped, not sent; the clear below also sweeps it.
    const fresh = intents.filter((intent) => {
      if (now - intent.closedAt > CLIENT_HOSTED_BROWSER_CLOSE_INTENT_MAX_AGE_MS) {
        settled.push(intent.browserPageId)
        return false
      }
      return true
    })
    for (const intent of fresh) {
      try {
        await callRuntimeRpc(
          { kind: 'environment', environmentId: trimmed },
          'browser.tabClose',
          {
            worktree: toRuntimeWorktreeSelector(intent.worktreeId),
            page: intent.browserPageId
          },
          { timeoutMs: REPLAY_TIMEOUT_MS }
        )
        settled.push(intent.browserPageId)
      } catch (error) {
        if (isBrowserPageDefinitivelyGone(error)) {
          settled.push(intent.browserPageId)
          continue
        }
        console.warn(
          '[client-hosted-browser] deferred replaying a close for',
          intent.browserPageId,
          error
        )
      }
    }
    store.clearClientHostedBrowserCloseIntents(trimmed, settled)
  } finally {
    replayingEnvironmentIds.delete(trimmed)
  }
}
