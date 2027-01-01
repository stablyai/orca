import { expect } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { botMessageBody } from '../../bots/runs/bot-run-message-body'
import {
  AUTOMATION_AGENT_CALLER,
  automationRunOperationId
} from '../launch/automation-run-operation'
import { rpcCallerOperationKey } from '../../runtime/rpc/callers/rpc-caller-identity'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  type QueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { earlierRunWaitsInChat } from '../dispatch/earlier-run-waits'

export const HOUR = 3_600_000

export const makeAutomation = (overrides: Partial<Automation> = {}): Automation => ({
  id: 'auto-1',
  name: 'Morning check',
  prompt: 'Check status',
  agentId: 'claude',
  projectId: '',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'ws-1',
  baseBranch: null,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY;BYMINUTE=0',
  dtstart: NOW,
  enabled: true,
  nextRunAt: NOW,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 60,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides
})

export const makeAutomationRun = (overrides: Partial<AutomationRun> = {}): AutomationRun => ({
  id: 'run-1',
  automationId: 'auto-1',
  title: 'Morning check',
  scheduledFor: NOW,
  status: 'dispatched',
  trigger: 'scheduled',
  workspaceId: 'ws-1',
  sessionKind: 'chat',
  chatSessionId: null,
  terminalSessionId: null,
  outputSnapshot: null,
  usage: null,
  error: null,
  startedAt: null,
  dispatchedAt: null,
  createdAt: NOW,
  ...overrides
})

export const slotSkipped = (
  runs: readonly AutomationRun[],
  runsIn: 'new' | 'chat' | 'none' = 'new'
) => {
  const chat = runsIn === 'chat' ? { chat: { sessionId: SESSION } } : {}
  const bot =
    runsIn === 'none' ? undefined : { botId: 'bot-1', runsIn, resultsTo: 'none' as const, ...chat }
  return earlierRunWaitsInChat({ listAutomationRuns: () => runs }, makeAutomation({ bot }), {
    ok: false,
    error: 'unused'
  })
}

export async function sendRunPrompt(
  rig: QueuedMessageTestRig,
  run: AutomationRun,
  purpose: 'run-message' | 'reuse-send' = 'run-message'
) {
  const id = automationRunOperationId(run, purpose)
  const reuse = purpose === 'reuse-send'
  const automation = makeAutomation({ id: run.automationId, name: run.title, rrule: 'FREQ=HOURLY' })
  const meta = { runId: run.id, automation, trigger: run.trigger, instructionsLength: 12 }
  const body = reuse
    ? hostTestMessage('Check status')
    : botMessageBody('Check status', { automationRun: meta })
  const fields = { body: agentSessionMessagePayload(body) }
  const caller = reuse
    ? { callerKey: rpcCallerOperationKey(AUTOMATION_AGENT_CALLER) }
    : QUEUED_RIG_CALLER
  const envelope = rig.envelope(fields, 'agentSession.send', id)
  await rig.host.send(caller, { envelope, ...fields, body })
  await eventually(() =>
    expect(rig.dispatch.mock.calls.some(([c]) => c.clientMessageId === id)).toBe(true)
  )
  return id
}

export async function clearChat(t: { rig: QueuedMessageTestRig; fence: () => number }) {
  const fields = agentSessionConversationCommandFields('clear')
  const env = t.rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId())
  const res = await t.rig.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: { ...env, expectedRuntimeFence: t.fence() },
    command: 'clear'
  })
  expect(res).toMatchObject({ ok: true })
}
