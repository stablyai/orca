import { suggestionViewer } from '#shared/agent-session/view/live-read/prompt-suggestion-viewer'
import { AppState } from 'react-native'
import type { StructuredAgentSessionLiveTextViewer } from '#shared/agent-session/view/live-read/structured-agent-session-live-text-viewer'
import { currentAppStateStatus } from '../../../platform/app-state-status'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from './mobile-structured-agent-session-rpc'
import type { HostSubscribeCapabilities } from './mobile-structured-subscribe-capabilities'

/** Asks for a reply's text as it streams; without it the host sends only its saves, seconds apart.
 *  A read runs only while its chat is open, so the app being in front is the chat being on screen. */
export function mobileLiveTextViewer(
  client: RpcClient,
  sessionId: string,
  hold: {
    cached: HostSubscribeCapabilities | null
    capabilities: Promise<HostSubscribeCapabilities> | null
  },
  suggestionScope?: string | null
): StructuredAgentSessionLiveTextViewer {
  return {
    suggestions: suggestionScope
      ? suggestionViewer(
          suggestionScope,
          hold.cached?.suggestionFeedback ??
            hold.capabilities?.then((caps) => caps.suggestionFeedback === true) ??
            false
        )
      : undefined,
    supported:
      hold.cached?.liveTextViewer ??
      hold.capabilities?.then((caps) => caps.liveTextViewer) ??
      false,
    // iOS reports `inactive` under Control Center or a call banner, with the chat still in view.
    shown: () => currentAppStateStatus() !== 'background',
    subscribeShown: (changed) => {
      const subscription = AppState.addEventListener('change', changed)
      return () => subscription.remove()
    },
    setShown: (viewerId, shown, seq, suggestions) =>
      callAgentSession(client, 'agentSession.liveTextShown', {
        sessionId,
        viewerId,
        shown,
        seq,
        ...(suggestions ? { suggestions } : {})
      })
  }
}
