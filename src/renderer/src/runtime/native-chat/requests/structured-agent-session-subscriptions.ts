import '../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import '../../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import '../../rpc/calls/runtime-rpc-call'
import '../../rpc/compatibility/runtime-capability-proof'
import '../../hosts/capabilities/local-runtime-capabilities'
import { subscribeRuntimeRpc } from '../../rpc/subscriptions/runtime-rpc-subscribe'
import './structured-agent-session-request-timeouts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionSubscribeEvent,
  AgentSessionStatusEvent
} from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentSessionVoiceEvent } from '../../../../../shared/agent-session/agent-session-voice-conversation'
import type {
  AgentSessionGeminiLiveEvent,
  GeminiLiveVoiceName
} from '../../../../../shared/agent-session/gemini-live-voice'
import { callStructuredAgentSession } from './structured-agent-session-call'

async function subscribeStructuredAgentSessionMethod<TEvent>(
  target: RuntimeClientTarget,
  method: string,
  params: unknown,
  onEvent: (event: TEvent, runtimeId?: string) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeRuntimeRpc(target, method, params, {
    // The authenticated runtime travels with each frame, so a reader can pin what it was shown.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose frames are TEvent; unchecked as before.
    onEvent: (result, runtimeId) => onEvent(result as TEvent, runtimeId),
    onError,
    onClose
  })
}

export function subscribeStructuredAgentSession(
  target: RuntimeClientTarget,
  params: unknown,
  onEvent: (event: AgentSessionSubscribeEvent, runtimeId?: string) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribe',
    params,
    onEvent,
    onError,
    onClose
  )
}

/** Every structured session's projected status on one runtime, as the host publishes it. */
export function subscribeStructuredAgentSessionStatus(
  target: RuntimeClientTarget,
  onEvent: (event: AgentSessionStatusEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribeStatus',
    {},
    onEvent,
    onError,
    onClose
  )
}

/** Turns that settle, and prompts raised, from now on. The host sends no snapshot and replays
 *  nothing, so a subscriber that reconnects has missed whatever happened while it was away. */
export function subscribeStructuredAgentSessionTurnCompletions(
  target: RuntimeClientTarget,
  onEvent: (event: AgentSessionTurnCompletionEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribeTurnCompletions',
    // An older host ignores this and sends completions only: it raises no prompt alert, as before.
    { includePrompts: true },
    onEvent,
    onError,
    onClose
  )
}

/** One Codex voice attempt; unsubscribing stops the provider's voice session. */
export function subscribeStructuredAgentSessionVoice(
  target: RuntimeClientTarget,
  params: { sessionId: string; offerSdp: string; voice?: string },
  onEvent: (event: AgentSessionVoiceEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.voiceConversation',
    params,
    onEvent,
    onError,
    onClose
  )
}

/** One Gemini Live voice attempt; unsubscribing closes the host's Gemini Live WebSocket. */
export function subscribeStructuredAgentSessionGeminiLive(
  target: RuntimeClientTarget,
  params: { sessionId: string; callId: string; voice?: GeminiLiveVoiceName },
  onEvent: (event: AgentSessionGeminiLiveEvent) => void,
  onError: (error: unknown) => void,
  onClose: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.geminiLiveConversation',
    params,
    onEvent,
    onError,
    onClose
  )
}

export function sendStructuredAgentSessionGeminiLiveInput(
  target: RuntimeClientTarget,
  params:
    | { sessionId: string; callId: string; kind: 'audio'; pcmBase64: string }
    | { sessionId: string; callId: string; kind: 'audio-stream-end' | 'cancel-delegation' }
): Promise<{ accepted: boolean }> {
  return callStructuredAgentSession<{ accepted: boolean }>(
    target,
    'agentSession.geminiLiveInput',
    params
  )
}
