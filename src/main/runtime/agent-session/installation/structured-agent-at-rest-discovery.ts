// Shared provider-agnostic helpers for resting-chat `/` discovery and adapter wiring.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { enabledNativeChatVisualsSkill } from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { journalSqlReads } from '../../../native-chat/agent-session-journal/journal-sql-reads'
import type { SavedProviderTurnReads } from '../../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import type { StructuredAgentAdapterContext } from './structured-agent-runtime-registration-types'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

export type AtRestDiscoveryDeps = Pick<
  StructuredAgentSessionRuntimeDeps,
  | 'prepareSessionLinkedSkills'
  | 'readOnlySession'
  | 'nativeChatVisuals'
  | 'resolveLaunchArgs'
  | 'claudeCliFlags'
>

/** The bot folder a launch would load; rejects when it can't be brought up to date. */
export async function linkedSkills(deps: AtRestDiscoveryDeps, record: AgentSessionRecord) {
  return (await deps.prepareSessionLinkedSkills?.(record)) ?? NO_LINKED_SKILLS
}

/** The visuals skill a launch would load: none for a read-only chat, or with visuals off. */
export async function visualsSkill(deps: AtRestDiscoveryDeps, record: AgentSessionRecord) {
  return !deps.nativeChatVisuals || deps.readOnlySession?.(record.sessionId)
    ? null
    : enabledNativeChatVisualsSkill({ isEnabled: deps.nativeChatVisuals.isEnabled })
}

export function savedProviderTurns(context: StructuredAgentAdapterContext): SavedProviderTurnReads {
  const { readers } = context.journalDatabase
  return {
    hasProviderTurn: (sessionId, nativeId, sinceFence) =>
      journalSqlReads(readers, sessionId).hasProviderTurn(nativeId, sinceFence),
    hasRecordedItem: (sessionId, itemId) =>
      journalSqlReads(readers, sessionId).hasRecordedItem(itemId)
  }
}

export function optionalBackgroundCompaction(backgroundCompaction?: () => boolean): {
  backgroundCompaction?: () => boolean
} {
  return backgroundCompaction ? { backgroundCompaction } : {}
}
