import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { hasActiveOrchestratedWorkersForParent } from '#shared/notifications/multi-agent-notification-policy'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import type { BotController } from '../../../bots/core/bot-controller'
import type { BotSessionHooks } from '../../../bots/turns/bot-turn-ended'
import { flushDeferredGroupUnreadIfSettled } from '../../../bots/groups/bot-group-deferred-unread'
import {
  botGroupReplyHasActiveMentionHandoff,
  botGroupRoomHasActiveWork
} from '../../../bots/groups/bot-group-notification-policy'
import { loadedBotGroupsForRuntime } from '../../../bots/groups/bot-group-runtime-registry'
import { isOwnerWorkSession } from '../../../bots/team-share/work-person'
import { sessionRepliesInSlack } from '../../../external-conversations/external-conversation-links'
import { isStructuredAttentionMuted } from '../lifecycle/structured-agent-session-mobile-attention'
import type { RuntimeBots, RuntimeBotsDeps } from '../runtime-bots-contract'
import type { BotWorkspaces } from './bot-workspaces'

/** Decides when a chat asks for its owner's attention on a phone. */
export function botAttentionRules(
  { host, catalog, events, agents }: RuntimeBotsDeps,
  workspaces: BotWorkspaces,
  bots: Pick<BotController, 'list'>,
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
      const orchestrationContexts = agents.agentProjections.orchestrationReply.current()
      if (groupRoom) {
        const groups = loadedBotGroupsForRuntime(host.key, sessionId)
        if (groups) {
          const fullGroup = groups.db.botGroups.records.readBotGroupRecord(groupRoom.group.id)
          if (fullGroup !== 'missing' && fullGroup !== 'unreadable') {
            if (
              botGroupRoomHasActiveWork(groups, fullGroup, groupRoom.threadId, {
                excludeSessionId: sessionId,
                orchestrationContexts
              })
            ) {
              return true
            }
            if (
              botGroupReplyHasActiveMentionHandoff(
                fullGroup,
                groupRoom.threadId,
                bots.list(),
                sessionId,
                lastAssistantMessage
              )
            ) {
              return true
            }
          }
        }
      }
      return hasActiveOrchestratedWorkersForParent(orchestrationContexts, {
        paneKeys: [chatPaneKey(sessionId)]
      })
    },
    onMultiAgentSessionIdle: (sessionId) => {
      const groups = loadedBotGroupsForRuntime(host.key, sessionId)
      const seat = groups?.store.memberOf(sessionId)
      if (groups && seat && groups.deferredUnread.hasRoom(seat.group.id, seat.threadId)) {
        flushDeferredGroupUnreadIfSettled(groups, seat.group.id, seat.threadId, {
          excludeSessionId: sessionId,
          replyingBotId: seat.member.botId,
          orchestrationContexts: agents.agentProjections.orchestrationReply.current()
        })
      }
    },
    isBotHome: (workspaceId) => workspaces.homes.byHome(physicalWorkspaceOf(workspaceId)) !== null,
    isOwnerSession: (sessionId) => isOwnerWorkSession(host.service, sessionId),
    repliesInSlack: (id) => !!host.store && sessionRepliesInSlack(host.store, id),
    reconcileQuestion: (scope, sessionId, questionId) =>
      events.mobileNotifications.reconcileStructuredQuestionAttention(scope, sessionId, questionId)
  }
}
