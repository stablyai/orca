import { subscribeRuntimeRpc } from '../../rpc/subscriptions/runtime-rpc-subscribe'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionSubscribeEvent,
  AgentSessionStatusEvent
} from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'

async function subscribeStructuredAgentSessionMethod<TEvent>(
  target: RuntimeClientTarget,
  method: string,
  params: unknown,
  onEvent: (event: TEvent, runtimeId?: string) => void,
  onError: (error: unknown) => void,
  onClose: () => void,
  onLost?: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeRuntimeRpc(target, method, params, {
    // The authenticated runtime travels with each frame, so a reader can pin what it was shown.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the method whose frames are TEvent; unchecked as before.
    onEvent: (result, runtimeId) => onEvent(result as TEvent, runtimeId),
    onError,
    onClose,
    onLost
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
  onEvent: (event: AgentSessionStatusEvent, runtimeId?: string) => void,
  onError: (error: unknown) => void,
  onClose: () => void,
  onLost?: () => void
): Promise<{ unsubscribe: () => void }> {
  return subscribeStructuredAgentSessionMethod(
    target,
    'agentSession.subscribeStatus',
    {},
    onEvent,
    onError,
    onClose,
    onLost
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
