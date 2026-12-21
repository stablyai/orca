import type {
  AgentSessionAwaitedQuestion,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { NotificationDispatchRequest } from '../../../../shared/notifications/notification-settings-types'
import { isNotificationSourceEnabled } from '../../../../shared/notifications/notification-source-gate'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botGroupRoomPaneKey } from '../../../../shared/bots/bot-notification-pane-keys'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { isBotSpawnedNewsMuted } from '../../../../shared/bots/bot-spawned-agent-mute'
import { buildNotificationOptions } from '../../../ipc/notifications/notification-options'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type {
  BotGroupRoomOfSession,
  StructuredAttentionMobileDelivery,
  StructuredAttentionMobileDeliveryDeps,
  StructuredAttentionWorkspaceLabels
} from './structured-agent-session-mobile-attention'

export function readLabels(
  deps: StructuredAttentionMobileDeliveryDeps,
  scope: AgentSessionExecutionLocation
): StructuredAttentionWorkspaceLabels {
  try {
    return deps.readWorkspaceLabels(scope)
  } catch {
    // A label is presentation: without one the alert still goes out, worded generically.
    return {}
  }
}

// A member runs in its bot's home but is answered in its room, so a tap opens the room.
// Phones have no thread rooms yet: a thread member's tap keeps opening its own chat.
export function readBotGroupRoomSafe(
  deps: StructuredAttentionMobileDeliveryDeps,
  sessionId: string
): BotGroupRoomOfSession | null {
  try {
    return deps.readBotGroupRoom?.(sessionId) ?? null
  } catch {
    return null
  }
}

export function tapDestination(
  room: BotGroupRoomOfSession | null,
  scope: AgentSessionExecutionLocation,
  paneKey: string
): { worktreeId: string; paneKey: string } {
  return room && !room.threadId
    ? {
        worktreeId: folderWorkspaceKey(room.group.folderWorkspaceId),
        paneKey: botGroupRoomPaneKey(room.group.id)
      }
    : { worktreeId: scope.workspaceId, paneKey }
}

function readAwaitedQuestion(
  summary: AgentSessionStatusSummary
): AgentSessionAwaitedQuestion | undefined {
  const question = summary.awaitsQuestion
  return summary.awaitsAnswer === true && question && question.itemId.length > 0
    ? question
    : undefined
}

export function createStructuredQuestionAttentionObserver(
  deps: StructuredAttentionMobileDeliveryDeps
): StructuredAttentionMobileDelivery['observeStatus'] {
  const observedQuestions = new Map<
    string,
    { scope: AgentSessionExecutionLocation; questionId: string | null }
  >()
  const reconcileQuestion = (
    scope: AgentSessionExecutionLocation,
    sessionId: string,
    awaitingQuestionId: string | null
  ): void => {
    deps.reconcileQuestion?.(scope, sessionId, awaitingQuestionId)
  }
  const deliverQuestion = (
    summary: AgentSessionStatusSummary,
    scope: AgentSessionExecutionLocation,
    question: AgentSessionAwaitedQuestion
  ): void => {
    const sessionId = summary.sessionId
    if (deps.isOwnerSession && !deps.isOwnerSession(sessionId)) {
      return
    }
    const paneKey = chatPaneKey(sessionId)
    const readOrchestration = () => deps.readOrchestration(paneKey)
    if (deps.isMuted(scope, { agentState: 'blocked' })) {
      return
    }
    const groupRoom = readBotGroupRoomSafe(deps, sessionId)
    const isBotSession =
      groupRoom !== null ||
      isBotGroupMemberSession(sessionId) ||
      deps.isBotHome?.(scope.workspaceId) === true
    if (
      groupRoom === null &&
      isBotSpawnedNewsMuted(
        { agentState: 'blocked', asksOnlyQuestions: true },
        () => deps.readBotWorkspacePlace?.(scope) ?? null,
        readOrchestration
      )
    ) {
      return
    }
    const settings = deps.readNotificationSettings()!
    const attentionKey = agentSessionQuestionAttentionKey(scope, sessionId, question.itemId)
    const request: NotificationDispatchRequest = {
      source: 'agent-task-complete',
      surface: 'agent-session',
      worktreeId: scope.workspaceId,
      ...readLabels(deps, scope),
      agentState: 'blocked',
      agentType: summary.agent,
      ...(summary.latestPrompt ? { agentPrompt: summary.latestPrompt } : {}),
      agentPendingPrompt: { question: question.text },
      ...(isBotSession ? { agentBotSession: true as const } : {})
    }
    const { title, body } = buildNotificationOptions(
      request,
      getRuntimeDesktopSurface().translateNotification
    )
    const desktopAllowed = isNotificationSourceEnabled(settings, 'agent-task-complete', 'blocked')
    deps.dispatch({
      type: 'notification',
      emittedAt: (deps.now ?? Date.now)(),
      source: 'agent-task-complete',
      ...(!desktopAllowed ? { desktopAllowed: false } : {}),
      title,
      body,
      ...tapDestination(groupRoom, scope, paneKey),
      notificationId: attentionKey,
      attentionKey,
      agentState: 'blocked'
    })
  }
  return (summary, scope, options) => {
    const question = readAwaitedQuestion(summary)
    const questionId = question?.itemId ?? null
    const sessionId = summary.sessionId
    const previous = observedQuestions.get(sessionId)
    observedQuestions.set(sessionId, { scope, questionId })
    if (!previous) {
      reconcileQuestion(scope, sessionId, questionId)
      if (!options.replay && question) {
        deliverQuestion(summary, scope, question)
      }
      return
    }
    const moved = !agentSessionExecutionLocationsEqual(previous.scope, scope)
    if (moved) {
      reconcileQuestion(previous.scope, sessionId, null)
    }
    if (!moved && previous.questionId === questionId) {
      return
    }
    reconcileQuestion(scope, sessionId, questionId)
    if (question) {
      deliverQuestion(summary, scope, question)
    }
  }
}
