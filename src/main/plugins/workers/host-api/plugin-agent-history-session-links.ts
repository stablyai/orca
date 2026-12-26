import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import {
  aiVaultHistoryAgents,
  isAiVaultAgent
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { historyRowOwnershipLookup } from '../../../ai-vault/structured-sessions/history-row-ownership-lookup'
import type { PluginHistorySession } from './plugin-agent-history'
import type { PluginAgentStatusRow } from './plugin-workspace-projection'

type HistoryIdentity = Pick<
  PluginHistorySession,
  'agent' | 'sessionId' | 'filePath' | 'hostId' | 'orcaSessionId'
>

function transcriptKey(agent: string, providerId: string, path: string): string {
  return JSON.stringify([
    agent,
    providerId,
    normalizeRuntimePathForLocalPlatform(path, process.platform)
  ])
}

/** Only match a live terminal when its reported transcript identifies this exact history row. */
export function pluginHistorySessionLinker(
  rows: readonly PluginAgentStatusRow[]
): (session: HistoryIdentity) => string | undefined {
  const currentOwner = historyRowOwnershipLookup()
  const byTranscript = new Map<string, string | null>()
  for (const {
    agentType,
    connectionId,
    orcaSessionId,
    providerSession,
    providerSessionOnly
  } of rows) {
    if (
      providerSessionOnly ||
      connectionId ||
      !agentType ||
      !providerSession?.transcriptPath ||
      !orcaSessionId ||
      !isOrcaSessionId(orcaSessionId)
    ) {
      continue
    }
    const key = transcriptKey(agentType, providerSession.id, providerSession.transcriptPath)
    const existing = byTranscript.get(key)
    byTranscript.set(
      key,
      existing === undefined || existing === orcaSessionId ? orcaSessionId : null
    )
  }
  return (session) => {
    if (session.hostId !== LOCAL_EXECUTION_HOST_ID) {
      return undefined
    }
    // The history rows outlive provider switches; only expose a still-owned link.
    if (session.orcaSessionId && currentOwner?.(session)?.sessionId === session.orcaSessionId) {
      return session.orcaSessionId
    }
    const agents = isAiVaultAgent(session.agent)
      ? aiVaultHistoryAgents(session.agent)
      : [session.agent]
    let match: string | undefined
    for (const agent of agents) {
      const candidate = byTranscript.get(transcriptKey(agent, session.sessionId, session.filePath))
      if (candidate === null || (candidate && match && candidate !== match)) {
        return undefined
      }
      match = candidate ?? match
    }
    return match
  }
}
