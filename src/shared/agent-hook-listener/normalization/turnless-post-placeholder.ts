import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload } from '../listener-event'
import { isPiRowRestatement } from '../providers/pi-family/pi-row-restatement'
import { readString } from '../tool-input-preview'
import type { AgentHookSource } from '../transport/agent-hook-relay'

type TurnlessPost = {
  markers: Pick<AgentHookEventPayload, 'providerSessionOnly' | 'restatesClientRow'>
  placeholder: ParsedAgentStatusPayload | null
}

/** Posts that state no turn still need a payload to cross the transport; their marker tells receivers to discard its turn. */
export function readTurnlessPost(
  source: AgentHookSource,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  evidence: { hasProviderSession: boolean; clientMayHoldRow: boolean }
): TurnlessPost {
  // A transcript session_start / Freehand on_session_start carries resume identity while idle.
  if (
    (((source === 'pi' || source === 'prime-agent' || source === 'jcode') &&
      eventName === 'session_start') ||
      (source === 'freehand' && eventName === 'on_session_start')) &&
    evidence.hasProviderSession
  ) {
    return {
      markers: { providerSessionOnly: true },
      placeholder: normalizeAgentStatusPayload({ state: 'done', prompt: '', agentType: source })
    }
  }
  if (evidence.clientMayHoldRow && isPiRowRestatement(source, eventName)) {
    return {
      markers: { restatesClientRow: true },
      placeholder: normalizeAgentStatusPayload({
        state: 'working',
        prompt: '',
        agentType: source,
        model: readString(hookPayload, 'model'),
        modelSwitchCommand: hookPayload.model_switch_command,
        subagents: hookPayload.subagents
      })
    }
  }
  return { markers: {}, placeholder: null }
}
