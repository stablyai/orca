import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/server-types'
import type { PluginAgentStatusChangedPayload } from '../../../shared/plugins/events/plugin-events'
import { readPluginPromptKind } from '../../../shared/plugins/events/plugin-agent-prompt-kind'
import type { WorktreeMetaIdentitySource } from '../../persistence/worktree-meta-host-identity'
import { pluginAgentWorkspaceListId } from './plugin-event-workspace-id'
import { pluginAgentSessionId } from '../workers/host-api/plugin-workspace-projection'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'

/** Exclude restored rows from live automation triggers; optional mainAgent preserves old-host compatibility.
 *  `store` names each worktree by the id `workspace.list` gives it. */
export function projectPluginAgentStatusChangedPayload(
  enriched: Pick<
    EnrichedAgentHookEventPayload,
    | 'worktreeId'
    | 'connectionId'
    | 'paneKey'
    | 'receivedAt'
    | 'restoredUnconfirmed'
    | 'payload'
    | 'providerSession'
  >,
  store: WorktreeMetaIdentitySource | null | undefined
): PluginAgentStatusChangedPayload | null {
  if (enriched.restoredUnconfirmed) {
    return null
  }
  // A teammate's agent on this host reaches plugins as a paired computer's does: in its Home.
  const worktreeId = enriched.worktreeId ? toWireWorkspaceId(enriched.worktreeId) : undefined
  const mainAgent = enriched.payload.mainAgent
  const prompt = readPluginPromptKind(enriched.payload)
  const sessionId = pluginAgentSessionId(enriched.providerSession)
  const listId = worktreeId
    ? pluginAgentWorkspaceListId(store, worktreeId, enriched.connectionId)
    : undefined
  return {
    workspaceId: worktreeId ?? null,
    ...(listId ? { workspaceListId: listId } : {}),
    paneKey: enriched.paneKey,
    state: enriched.payload.state,
    ...(prompt ? { prompt } : {}),
    receivedAt: enriched.receivedAt,
    ...(mainAgent
      ? {
          mainAgent: {
            state: mainAgent.state,
            ...(mainAgent.outcome ? { outcome: mainAgent.outcome } : {}),
            stateStartedAt: mainAgent.stateStartedAt
          }
        }
      : {}),
    ...(sessionId ? { sessionId } : {})
  }
}
