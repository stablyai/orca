import type { BotSessionHooks } from '../../../bots/turns/bot-turn-ended'
import {
  botGroupReplyHasActiveMentionHandoff,
  botGroupRoomHasActiveWork
} from '../../../bots/groups/bot-group-notification-policy'
import { loadedBotGroups } from '../../../bots/groups/bot-group-runtime-registry'
import { isOwnerWorkSession } from '../../../bots/team-share/work-person'
import { sessionRepliesInSlack } from '../../../external-conversations/external-conversation-links'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { isStructuredAttentionMuted } from '../lifecycle/structured-agent-session-mobile-attention'
import type { RuntimeBots, RuntimeBotsDeps } from '../runtime-bots-contract'
import type { BotWorkspaces } from './bot-workspaces'

function sessionHasActiveOrchestratedWorkers(
  runtime: RuntimeBotsDeps['host']['service'],
  sessionId: string
): boolean {
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (!db || db.isClosed) {
    return false
  }
  try {
    const row = db.db
      .prepare(
        `SELECT 1 FROM runs r
           JOIN dispatch_contexts d ON d.run_id = r.id
          WHERE r.legacy = 0
            AND r.coordinator_orca_session_id = ?
            AND r.coordinator_orca_session_id_generation = r.consumer_generation
            AND d.status IN ('pending', 'dispatched')
          LIMIT 1`
      )
      .get(sessionId)
    return row !== undefined
  } catch {
    return false
  }
}

/** Decides when a chat asks for its owner's attention on a phone. */
export function botAttentionRules(
  { host, catalog, events }: RuntimeBotsDeps,
  workspaces: BotWorkspaces,
  botSessions: () => BotSessionHooks
): ReturnType<RuntimeBots['botAttentionDeliveryDeps']> {
  return {
    isMuted: (scope, news) =>
      isStructuredAttentionMuted(
        {
          isWorkspaceMuted: (id) => catalog.isWorkspaceNotificationMuted(id),
          bots: () => workspaces.homes.byHomeList(scope.workspaceId)
        },
        scope,
        news
      ),
    readBotWorkspacePlace: (scope) => workspaces.placeOf(scope.workspaceId, scope.executionHostId),
    readBotGroupRoom: (sessionId) => botSessions().groupRoomOf(sessionId),
    readBotNotificationMode: (workspaceId) =>
      workspaces.homes.byHome(physicalWorkspaceOf(workspaceId))?.notifications?.multiAgentMode,
    hasActiveMultiAgentWork: ({ sessionId, groupRoom, lastAssistantMessage }) => {
      if (groupRoom) {
        const groups = loadedBotGroups(host.service, sessionId)
        if (groups) {
          const fullGroup = groups.db.botGroups.records.readBotGroupRecord(groupRoom.group.id)
          if (fullGroup !== 'missing' && fullGroup !== 'unreadable') {
            if (
              botGroupRoomHasActiveWork(groups, fullGroup, groupRoom.threadId, {
                excludeSessionId: sessionId
              })
            ) {
              return true
            }
            if (
              botGroupReplyHasActiveMentionHandoff(
                fullGroup,
                groupRoom.threadId,
                host.service.parts.bots.records.list(),
                sessionId,
                lastAssistantMessage
              )
            ) {
              return true
            }
          }
        }
      }
      return sessionHasActiveOrchestratedWorkers(host.service, sessionId)
    },
    isBotHome: (workspaceId) => workspaces.homes.byHome(physicalWorkspaceOf(workspaceId)) !== null,
    isOwnerSession: (sessionId) => isOwnerWorkSession(host.service, sessionId),
    repliesInSlack: (id) => !!host.store && sessionRepliesInSlack(host.store, id),
    reconcileQuestion: (scope, sessionId, questionId) =>
      events.mobileNotifications.reconcileStructuredQuestionAttention(scope, sessionId, questionId)
  }
}
