import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import { agentToolHookTerminalId } from '../../agent-hooks/tool-events/agent-tool-call-reader'
import { notifyPluginHook, pluginHookWanted } from '../hooks/plugin-hook-dispatch'
import { pluginAgentSessionId } from '../workers/host-api/plugin-workspace-projection'

const PROMPT_MAX_CHARS = 4096
// Why: one entry per live pane; a pane that never finishes another turn keeps its last key.
const lastReportedTurn = new Map<string, number>()

/** Fires `agent.turn.after` once per finished main-agent turn from the enriched status stream. */
export function notifyAgentTurnAfter(row: EnrichedAgentHookEventPayload): void {
  if (!pluginHookWanted('agent.turn.after')) {
    return
  }
  if (
    row.isReplay ||
    row.restoredUnconfirmed ||
    row.providerSessionOnly ||
    row.programStatusOnly ||
    row.identityOnly
  ) {
    return
  }
  const { mainAgent } = row.payload
  if ((mainAgent?.state ?? row.payload.state) !== 'done') {
    return
  }
  // Why: a done row can be republished; the host's turn end time is the one stable key.
  const endedAt = row.turnEndedAt
  if (endedAt === undefined || lastReportedTurn.get(row.paneKey) === endedAt) {
    return
  }
  lastReportedTurn.set(row.paneKey, endedAt)
  const terminalId = agentToolHookTerminalId(row.paneKey)
  const sessionId = pluginAgentSessionId(row.providerSession)
  const prompt = row.payload.prompt.slice(0, PROMPT_MAX_CHARS)
  notifyPluginHook('agent.turn.after', {
    agent: row.source ?? row.payload.agentType ?? 'unknown',
    workspaceId: row.worktreeId ?? null,
    paneKey: row.paneKey,
    ...(terminalId ? { terminalId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(prompt ? { prompt } : {}),
    ...(mainAgent?.outcome ? { outcome: mainAgent.outcome } : {}),
    ...(row.turnStartedAt !== undefined ? { startedAt: row.turnStartedAt } : {}),
    endedAt,
    ...(row.payload.model ? { model: row.payload.model } : {})
  })
}
