import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import {
  RuntimeMobileNotificationController,
  type MobileNotificationEvent
} from '../../push/notifications/runtime-mobile-notification-controller'
import {
  createStructuredAttentionMobileDelivery,
  type StructuredAttentionMobileDeliveryDeps
} from './structured-agent-session-mobile-attention'

const SESSION_ID = 'async-question-chat'
const NOW = 1_760_000_000_000
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: 'repo::/tmp/wt',
  workspaceKind: 'git-worktree'
}

function summary(
  question?: { itemId: string; text: string },
  extra: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary {
  return {
    sessionId: SESSION_ID,
    workspaceId: SCOPE.workspaceId,
    agent: 'codex',
    status: 'working',
    latestPrompt: 'Build the view',
    updatedAt: NOW,
    ...(question ? { awaitsAnswer: true as const, awaitsQuestion: question } : {}),
    ...extra
  }
}

function questionSummary(itemId: string, text = 'Which view should I use?') {
  return summary({ itemId, text })
}

function createDelivery(
  controller: RuntimeMobileNotificationController,
  overrides: Partial<StructuredAttentionMobileDeliveryDeps> = {}
) {
  return createStructuredAttentionMobileDelivery({
    readNotificationSettings: () => getDefaultNotificationSettings(),
    readWorkspaceLabels: () => ({ repoLabel: 'repo', worktreeLabel: 'wt' }),
    isMuted: () => false,
    readOrchestration: () => undefined,
    dispatch: (event) => controller.dispatch(event),
    reconcile: () => {},
    reconcileQuestion: (scope, sessionId, awaitingQuestionId) =>
      controller.reconcileStructuredQuestionAttention({ scope, sessionId, awaitingQuestionId }),
    now: () => NOW,
    ...overrides
  })
}

describe('notification-layer async question attention', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-question-attention-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('posts one alert for the open question and retires it on answer or Skip', async () => {
    const controller = new RuntimeMobileNotificationController()
    controller.configureDismissalStore(dir)
    const events: MobileNotificationEvent[] = []
    controller.onDispatched((event) => events.push(event))
    const delivery = createDelivery(controller)
    const questionKey = agentSessionQuestionAttentionKey(SCOPE, SESSION_ID, 'q-1')

    delivery.observeStatus(questionSummary('q-1'), SCOPE, { replay: false })
    delivery.observeStatus(questionSummary('q-1'), SCOPE, { replay: false })
    delivery.observeStatus(questionSummary('q-1'), SCOPE, { replay: true })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'notification',
      source: 'agent-task-complete',
      notificationId: questionKey,
      attentionKey: questionKey,
      agentState: 'blocked',
      title: 'repo / wt - Codex needs input',
      body: 'Which view should I use?',
      worktreeId: SCOPE.workspaceId,
      paneKey: chatPaneKey(SESSION_ID)
    })
    expect(events[0]).not.toHaveProperty('structuredOrigin')

    delivery.observeStatus(summary(), SCOPE, { replay: false })
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ type: 'dismiss', notificationId: questionKey })
    delivery.observeStatus(summary(), SCOPE, { replay: false })
    expect(events).toHaveLength(2)

    delivery.observeStatus(questionSummary('q-2', 'Pick another view'), SCOPE, {
      replay: true
    })
    expect(events).toHaveLength(3)
    expect(events[2]).toMatchObject({
      type: 'notification',
      notificationId: agentSessionQuestionAttentionKey(SCOPE, SESSION_ID, 'q-2'),
      body: 'Pick another view'
    })

    delivery.observeStatus(summary(undefined, { asyncQuestionsSkippedThrough: 'q-2' }), SCOPE, {
      replay: false
    })
    expect(events).toHaveLength(4)
    expect(events[3]).toMatchObject({
      type: 'dismiss',
      notificationId: agentSessionQuestionAttentionKey(SCOPE, SESSION_ID, 'q-2')
    })
    await controller.closeDismissals()
  })

  it('stays silent on restore but clears a persisted alert when the question settles', async () => {
    const questionKey = agentSessionQuestionAttentionKey(SCOPE, SESSION_ID, 'q-1')
    const original = new RuntimeMobileNotificationController()
    original.configureDismissalStore(dir)
    original.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'repo / wt - Codex needs input',
      body: 'Which view should I use?',
      notificationId: questionKey,
      attentionKey: questionKey,
      agentState: 'blocked'
    })
    await original.closeDismissals()

    const restarted = new RuntimeMobileNotificationController()
    restarted.configureDismissalStore(dir)
    const events: MobileNotificationEvent[] = []
    restarted.onDispatched((event) => events.push(event))
    const delivery = createDelivery(restarted)

    delivery.observeStatus(questionSummary('q-1'), SCOPE, { replay: true })
    expect(events).toEqual([])
    delivery.observeStatus(questionSummary('q-1'), SCOPE, { replay: false })
    expect(events).toEqual([])

    delivery.observeStatus(summary(), SCOPE, { replay: false })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'dismiss', notificationId: questionKey })
    await restarted.closeDismissals()
  })

  it('retires a persisted question alert when restored status has no open question', async () => {
    const questionKey = agentSessionQuestionAttentionKey(SCOPE, SESSION_ID, 'q-1')
    const original = new RuntimeMobileNotificationController()
    original.configureDismissalStore(dir)
    original.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'repo / wt - Codex needs input',
      body: 'Which view should I use?',
      notificationId: questionKey,
      attentionKey: questionKey,
      agentState: 'blocked'
    })
    await original.closeDismissals()

    const restarted = new RuntimeMobileNotificationController()
    restarted.configureDismissalStore(dir)
    const events: MobileNotificationEvent[] = []
    restarted.onDispatched((event) => events.push(event))
    const delivery = createDelivery(restarted)

    delivery.observeStatus(summary(undefined, { asyncQuestionsSkippedThrough: 'q-1' }), SCOPE, {
      replay: true
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'dismiss', notificationId: questionKey })
    await restarted.closeDismissals()
  })

  it('moves an open question alert when the chat reports from another location', async () => {
    const controller = new RuntimeMobileNotificationController()
    controller.configureDismissalStore(dir)
    const events: MobileNotificationEvent[] = []
    controller.onDispatched((event) => events.push(event))
    const delivery = createDelivery(controller)
    const movedScope: AgentSessionExecutionLocation = {
      ...SCOPE,
      workspaceId: 'repo::/tmp/moved'
    }

    delivery.observeStatus(questionSummary('q-move'), SCOPE, { replay: false })
    delivery.observeStatus(questionSummary('q-move'), movedScope, { replay: false })

    expect(events).toHaveLength(3)
    expect(events[1]).toMatchObject({
      type: 'dismiss',
      notificationId: agentSessionQuestionAttentionKey(SCOPE, SESSION_ID, 'q-move')
    })
    expect(events[2]).toMatchObject({
      type: 'notification',
      notificationId: agentSessionQuestionAttentionKey(movedScope, SESSION_ID, 'q-move')
    })
    await controller.closeDismissals()
  })

  it('keeps question alerts behind the existing owner, mute and bot-spawned gates', () => {
    const controller = new RuntimeMobileNotificationController()
    const events: MobileNotificationEvent[] = []
    controller.onDispatched((event) => events.push(event))

    createDelivery(controller, { isMuted: () => true }).observeStatus(
      questionSummary('q-muted'),
      SCOPE,
      { replay: false }
    )
    createDelivery(controller, { isOwnerSession: () => false }).observeStatus(
      questionSummary('q-owner'),
      SCOPE,
      { replay: false }
    )
    createDelivery(controller, { readBotWorkspacePlace: () => 'below-home' }).observeStatus(
      questionSummary('q-bot'),
      SCOPE,
      { replay: false }
    )
    expect(events).toEqual([])
  })
})
