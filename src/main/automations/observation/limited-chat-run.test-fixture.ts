import { expect } from 'vitest'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { foldAutomationEvent } from '../../persistence/scheduling-automations/automation-run-occurrence-folding'
import { runForEvent, type AutomationTriggerRunContext } from '../automation-trigger-runs'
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
  createQueuedMessageTestRig,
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

export async function setupSlotWaits(options?: { asleep?: () => boolean; asRun?: AutomationRun }) {
  let clock = NOW + 1000
  const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/A' }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: home },
    acquiredAccountHome: () => home,
    now: () => clock,
    usageLimitAutoContinue: {
      accountWitness: () => '/A',
      isEnabled: () => true,
      isWorkspaceAsleep: () => options?.asleep?.() ?? false,
      subscribe: () => () => {}
    }
  })
  const { host, store } = rig
  setStructuredAgentSessionHost(host)
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  host.deps.launchAccountHome = async () => home
  await host.tabs.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const id = options?.asRun ? await sendRunPrompt(rig, options.asRun) : await rig.workingSend()
  const limitTurn = async (msg: string, name: string, at: number, resetsAt = NOW + HOUR) => {
    await rig.settleAccepted(msg, name)
    const userItemId = agentJournalSubmissionKey(msg)
    await appendRunningTurn(journal, { fence: fence(), name, at, userItemId })
    await appendUsageLimitedTurn(journal, { fence: fence(), name, at, userItemId, resetsAt })
    host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  const continued = async (count: number) => {
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      if (host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect(rig.dispatch.mock.calls.length).toBe(count)
    })
    return rig.dispatch.mock.calls.at(-1)![0].clientMessageId
  }
  return { rig, host, journal, id, limitTurn, continued, fence, clock: (t: number) => (clock = t) }
}

export function setupLimitEvents() {
  const ev = (key: string) => ({
    triggerId: 'tr-1',
    source: 'github' as const,
    event: 'comment' as const,
    key,
    subject: 'PR#42',
    occurredAt: NOW
  })
  const auto = makeAutomation({ on: [{ id: 'tr-1', source: 'github', event: 'comment' }] })
  const runs = [
    makeAutomationRun({
      id: 'run-ev-1',
      trigger: 'event',
      chatSessionId: SESSION,
      event: ev('ev-1')
    })
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: foldAutomationEvent only reads and updates automations and automationRuns
  const state = { automations: [auto], automationRuns: runs } as unknown as PersistedState
  const dispatched: string[] = []
  const noop = () => {}
  const nil = async () => null
  const fail = () => Promise.reject(new Error('unexpected'))
  const ops = { state, flush: noop, recordManualRun: noop, getWorkspaceDisplayName: () => null }
  const ctx: AutomationTriggerRunContext = {
    store: {
      listAutomations: () => [auto],
      listAutomationRuns: () => runs.toReversed(),
      getSshTarget: () => undefined,
      parts: {
        automations: {
          getLatestAutomationOccurrence: () => null,
          getAutomationScheduleSpreadMs: () => 0,
          leavesWithBot: () => false
        }
      }
    },
    runs: {
      foldEvent: async (_id, runId, event) => foldAutomationEvent(ops, runId, event),
      createRun: async (_a, _for, trigger = 'event', event) => {
        const next = makeAutomationRun({
          id: `run-${runs.length + 1}`,
          trigger,
          status: 'pending',
          event
        })
        runs.push(next)
        return next
      },
      updateRun: fail,
      commitRun: fail,
      turnOff: fail,
      repeatSkip: nil,
      advanceNextRun: async () => auto
    },
    wakeGateDelayMs: 0,
    inLane: (_id, op) => op(),
    describeRefusal: nil,
    resolveTarget: () => ({
      ok: true,
      cwd: '/ws',
      bot: makeTestBot(),
      workspaceId: 'ws-1',
      runsIn: 'new'
    }),
    dispatch: async (_a, run) => (dispatched.push(run.id), run),
    launch: noop,
    once: null
  }
  const offer = (key: string) => runForEvent(ctx, 'auto-1', ev(key))
  return { offer, runs, dispatched }
}
