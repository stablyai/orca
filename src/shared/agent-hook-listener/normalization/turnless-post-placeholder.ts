import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload } from '../listener-event'
import {
  isPiRowRestatement,
  readPiComposerDraftReport
} from '../providers/pi-family/pi-row-restatement'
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
  // A transcript session_start carries resume identity while idle.
  if (
    (source === 'pi' || source === 'prime-agent' || source === 'jcode' || source === 'polytoken') &&
    eventName === 'session_start' &&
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
        subagents: hookPayload.subagents,
        composerDraft: readPiComposerDraftReport(hookPayload)
      })
    }
  }
  return { markers: {}, placeholder: null }
}
