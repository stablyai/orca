import type { AgentSessionPromptSuggestion } from '../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { structuredAgentSessionQueueSendsNext } from '../../../../../src/shared/agent-session/view/structured-agent-session-live-turn'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileNativeChatPromptSuggestions } from '../preferences/use-mobile-native-chat-desktop-preferences'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import { mobileStructuredAgentSessionWorking } from './mobile-structured-agent-session-working'

/** Ask only a host that takes the param, while the paired desktop's Suggested prompts is on. */
export function useMobileStructuredPromptSuggestionAsk(
  pairedHostClient: RpcClient | null | undefined,
  enabled: boolean,
  hostSupport: StructuredAgentSessionHostSupport | null | undefined
): boolean {
  const offered = enabled && hostSupport?.promptSuggestions === true
  return useMobileNativeChatPromptSuggestions(pairedHostClient ?? null, offered) && offered
}

/** Desktop's rule: only between turns of a confirmed live read; the composer adds its own. */
export function offeredStructuredPromptSuggestion(
  state: StructuredAgentSessionState,
  live: boolean
): AgentSessionPromptSuggestion | null {
  const suggestion = state.promptSuggestion
  if (!live || state.status !== 'ready' || !suggestion?.text) {
    return null
  }
  const working = mobileStructuredAgentSessionWorking(state)
  return working || structuredAgentSessionQueueSendsNext(state.nextQueuedMessageId, working)
    ? null
    : suggestion
}
