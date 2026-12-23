import {
  LOOK_AROUND_REFUSAL,
  lookAroundOrchestrationAllowed,
  REPLY_ONLY_REFUSAL
} from '../../bots/bot-look-around-policy'
import type { BotLookAroundStore } from '../../bots/bot-look-around-store'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import { CONNECTOR_POST_METHOD_NAMES } from '../../../shared/connectors/connector-action-metadata'
import { InvalidArgumentError } from './core'

const LOOK_AROUND_REFUSED_CONNECTOR_METHODS: ReadonlySet<string> = new Set([
  'connector.postOwner',
  'connector.reply',
  'connector.react',
  'connector.leaveThread'
])

// Only connector caller methods use params.sessionId / paneKey to name the caller (not a UI target).
const CONNECTOR_CALLER_SESSION_METHODS: ReadonlySet<string> = new Set(CONNECTOR_POST_METHOD_NAMES)

function callerSessionIds(
  request: { method: string; orchestrationCompatibilityEvidence?: { agentSessionId?: string } },
  params: unknown
): string[] {
  const ids: string[] = []
  const add = (value: unknown) => {
    if (typeof value === 'string' && value.length > 0) {
      ids.push(value)
    }
  }
  add(request.orchestrationCompatibilityEvidence?.agentSessionId)
  if (typeof params === 'object' && params !== null) {
    if ('callerSessionId' in params) {
      add(params.callerSessionId)
    }
    if (CONNECTOR_CALLER_SESSION_METHODS.has(request.method)) {
      if ('sessionId' in params) {
        add(params.sessionId)
      }
      if ('paneKey' in params && typeof params.paneKey === 'string') {
        add(chatPaneKeySessionId(params.paneKey))
      }
    }
  }
  return ids
}

/** An orchestration or connector call from a look-around run may only read: no workers, runs or
 *  outbound messages. A tidy-up run calls nothing: its inputs are all in its prompt. */
export function assertLookAroundMayCall(
  // Runtime test fakes may omit the store.
  runtime: { lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'> },
  request: { method: string; orchestrationCompatibilityEvidence?: { agentSessionId?: string } },
  pairedDeviceId: string | undefined,
  params?: unknown
): void {
  if (pairedDeviceId !== undefined) {
    return
  }
  const ids = callerSessionIds(request, params)
  for (const id of ids) {
    if (runtime.lookAround?.botOfTidyUp(id)) {
      throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
    }
  }
  const refusedForLookAround =
    (request.method.startsWith('orchestration.') &&
      !lookAroundOrchestrationAllowed(request.method)) ||
    LOOK_AROUND_REFUSED_CONNECTOR_METHODS.has(request.method)
  if (refusedForLookAround && ids.some((id) => runtime.lookAround?.botOfLook(id))) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}
