import type { HookListenerState } from '../../../listener-state'
import { readString } from '../../../tool-input-preview'
import { getOrCreateClaudeSubagentRoster } from './claude-roster-state'
import { upsertWorkingClaudeSubagent } from './claude-subagent-roster'
import { isClaudePostToolEvent } from './claude-tool-events'

const CLAUDE_HOOK_AGENT_ID_PREFIX = 'hook-agent-'

/** A result hook Claude did not wait for, from a child that is not working here. */
function outlivedItsChild(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  agentId: string
): boolean {
  return (
    isClaudePostToolEvent(eventName) &&
    state.claudeSubagentRosterByPaneKey.get(paneKey)?.get(agentId)?.state !== 'working'
  )
}

/** A child result that also outlived its session (/clear) must not name that session on the new one's row. */
export function isResultFromReplacedClaudeSession(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  agentId: string | undefined,
  hookPayload: Record<string, unknown>
): boolean {
  const sessionOwner = state.claudeSessionOwnerByPaneKey.get(paneKey)
  return (
    agentId !== undefined &&
    sessionOwner !== undefined &&
    sessionOwner !== readString(hookPayload, 'session_id') &&
    outlivedItsChild(state, eventName, paneKey, agentId)
  )
}

/** Marks a child working on its tool call or wait; a result only confirms a row that is already working. */
export function trackClaudeChildActivity(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  agentId: string,
  hookPayload: Record<string, unknown>
): void {
  // Why: `"type": "agent"` hook runs emit tool hooks (agent_type only if inherited) but never SubagentStop, so their row would stay working forever; real children may be untyped and start-less.
  if (
    agentId.startsWith(CLAUDE_HOOK_AGENT_ID_PREFIX) ||
    outlivedItsChild(state, eventName, paneKey, agentId)
  ) {
    return
  }
  upsertWorkingClaudeSubagent(
    getOrCreateClaudeSubagentRoster(state, paneKey),
    agentId,
    { agentType: readString(hookPayload, 'agent_type') },
    Date.now()
  )
}
