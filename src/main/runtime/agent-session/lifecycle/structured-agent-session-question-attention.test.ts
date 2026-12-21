import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import {
  RuntimeMobileNotificationController,
  type MobileNotificationEvent
} from '../../push/notifications/runtime-mobile-notification-controller'
import { createStructuredAttentionMobileDelivery } from './structured-agent-session-mobile-attention'

it('retires the delivered async question across replacement, Skip, answer and persisted restore', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-question-attention-'))
  const scope: AgentSessionExecutionLocation = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'workspace',
    workspaceKind: 'folder'
  }
  const controllers: RuntimeMobileNotificationController[] = []
  const events: MobileNotificationEvent[] = []
  const open = () => {
    const controller = new RuntimeMobileNotificationController()
    controllers.push(controller)
    controller.configureDismissalStore(dir)
    controller.onDispatched((event) => events.push(event))
    return createStructuredAttentionMobileDelivery({
      readNotificationSettings: getDefaultNotificationSettings,
      readWorkspaceLabels: () => ({}),
      isMuted: () => false,
      readOrchestration: () => undefined,
      dispatch: (event) => controller.dispatch(event),
      reconcile: (state) => controller.reconcileStructuredPromptAttention(state),
      reconcileQuestion: (location, id, question) =>
        controller.reconcileStructuredQuestionAttention(location, id, question)
    })
  }
  const summary = (questionId?: string): AgentSessionStatusSummary => ({
    sessionId: 'chat',
    workspaceId: 'workspace',
    agent: 'codex',
    latestPrompt: 'Build the view',
    status: 'working',
    updatedAt: 100,
    ...(questionId
      ? { awaitsAnswer: true, awaitsQuestion: { itemId: questionId, text: 'Which view?' } }
      : {})
  })
  const captured = () => events.map((event) => [event.type, event.notificationId])
  const q1 = 'agent-attention:local%00%00workspace:chat:question:q1'
  const q2 = 'agent-attention:local%00%00workspace:chat:question:q2'
  const q3 = 'agent-attention:local%00%00workspace:chat:question:q3'
  try {
    const delivery = open()
    delivery.observeStatus(summary(), scope, { replay: true })
    delivery.observeStatus(summary('q1'), scope, { replay: false })
    delivery.observeStatus(summary('q1'), scope, { replay: false })
    delivery.reconcile({ scope, sessionId: 'chat', pendingPromptIds: [] })
    delivery.observeStatus(summary('q2'), scope, { replay: true })
    expect(captured()).toEqual([
      ['notification', q1],
      ['dismiss', q1],
      ['notification', q2]
    ])
    delivery.forget('chat')
    delivery.observeStatus(summary('q2'), scope, { replay: true })
    expect(events).toHaveLength(3)
    await controllers[0].closeDismissals()

    const restored = open()
    restored.observeStatus(summary('q2'), scope, { replay: true })
    restored.observeStatus(summary('q2'), scope, { replay: false })
    expect(events).toHaveLength(3)
    restored.observeStatus({ ...summary(), asyncQuestionsSkippedThrough: 'q2' }, scope, {
      replay: false
    })
    restored.observeStatus(summary('q3'), scope, { replay: false })
    restored.observeStatus(summary(), scope, { replay: false })
    restored.observeStatus(summary(), scope, { replay: false })
    expect(captured()).toEqual([
      ['notification', q1],
      ['dismiss', q1],
      ['notification', q2],
      ['dismiss', q2],
      ['notification', q3],
      ['dismiss', q3]
    ])
    expect(events[3]).toMatchObject({
      dismissedDelivery: {
        notificationId: q2,
        notificationEpoch: expect.any(String),
        notificationSeq: 3
      }
    })
  } finally {
    await Promise.all(controllers.map((controller) => controller.closeDismissals()))
    rmSync(dir, { recursive: true, force: true })
  }
})
