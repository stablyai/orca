import { afterEach, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { foldAutomationEvent } from '../../persistence/scheduling-automations/automation-run-occurrence-folding'
import { runForEvent, type AutomationTriggerRunContext } from '../automation-trigger-runs'
import { automationRunOperationId } from '../launch/automation-run-operation'
import {
  clearChat,
  HOUR,
  makeAutomation,
  makeAutomationRun,
  sendRunPrompt,
  slotSkipped
} from '../observation/limited-chat-run.test-fixture'

let activeRig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  await activeRig?.dispose()
  activeRig = undefined
})

async function setup(options?: { asleep?: () => boolean; asRun?: AutomationRun }) {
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
  activeRig = rig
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

it('skips later slots while a run waits at a limit or behind a waiting card, and opens no chat with no open run', async () => {
  const t = await setup()
  const opened = [vi.spyOn(t.host, 'journalReads'), vi.spyOn(t.host, 'conversation')]
  const done = makeAutomationRun({ status: 'completed', chatSessionId: SESSION })
  expect(await slotSkipped([done], 'chat')).toBe(false)
  expect(opened.map((s) => s.mock.calls.length)).toEqual([0, 0])
  opened.forEach((s) => s.mockRestore())

  const cardRun = makeAutomationRun({ id: 'run-card', chatSessionId: SESSION })
  const cardId = automationRunOperationId(cardRun, 'run-message')
  await t.journal.queuedMessages.insert({
    messageId: cardId,
    body: { ...hostTestMessage('Check status'), origin: 'automation-run' },
    unattended: true,
    deliveryMode: 'queue'
  })
  const unread = vi.spyOn(t.host, 'journalReads').mockResolvedValue({
    ...t.journal.reads,
    usageLimitSweepCut: () => Promise.reject(new Error('busy'))
  })
  expect(await slotSkipped([cardRun], 'chat')).toBe(true)
  unread.mockRestore()
  await t.rig.deleteQueued(cardId)

  const waiting = makeAutomationRun({ chatSessionId: SESSION })
  const priorSkip = makeAutomationRun({ id: 'run-2', status: 'skipped_unavailable' })
  await t.host.usageLimitContinue.tick()
  expect(await slotSkipped([waiting], 'none')).toBe(false)
  await t.limitTurn(t.id, 'a', NOW + 500)
  await t.host.usageLimitContinue.tick()
  expect(await slotSkipped([waiting], 'none')).toBe(true)
  expect(await slotSkipped([waiting])).toBe(true)
  expect(await slotSkipped([priorSkip, waiting])).toBe(true)
  t.clock(NOW + HOUR + 60_000)
  expect(await slotSkipped([waiting])).toBe(true)
  await t.continued(2)
  expect(await slotSkipped([waiting])).toBe(false)
})

it('starts a new run for an event during a limit wait or unreadable chat instead of folding', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const t = await setup()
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
      parts: {
        automations: {
          getLatestAutomationOccurrence: () => null,
          getAutomationScheduleSpreadMs: () => 0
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
  expect((await offer('ev-2'))?.id).toBe('run-ev-1')
  expect(dispatched).toEqual([])
  await t.limitTurn(t.id, 'a', NOW + 500)
  await t.host.usageLimitContinue.tick()
  expect((await offer('ev-3'))?.id).toBe('run-2')
  runs[1] = { ...runs[1]!, status: 'dispatched', chatSessionId: SESSION }
  const readsSpy = vi.spyOn(t.host, 'journalReads')
  expect((await offer('ev-4'))?.id).toBe('run-3')
  expect(readsSpy).toHaveBeenCalledTimes(1)
  runs.length = 1
  readsSpy.mockRejectedValue(new Error('busy'))
  expect((await offer('ev-5'))?.id).toBe('run-2')
  readsSpy.mockRestore()
  runs.length = 1
  setStructuredAgentSessionHost(null)
  expect((await offer('ev-6'))?.id).toBe('run-2')
  expect(dispatched).toEqual(['run-2', 'run-3', 'run-2', 'run-2'])
})

it("skips slots for an older waiting run and through its second limit, never for another message's", async () => {
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup({ asRun: run })
  await t.limitTurn(t.id, 'a', NOW + 500)
  const failed = (chatSessionId: string) =>
    makeAutomationRun({ id: 'run-2', status: 'dispatch_failed', chatSessionId })
  expect(await slotSkipped([failed('other-chat'), run])).toBe(true)
  expect(await slotSkipped([failed(SESSION), run], 'chat')).toBe(true)
  const newer = Array.from({ length: 24 }, (_, i) =>
    makeAutomationRun({ id: `n-${i}`, chatSessionId: `c-${i % 12}` })
  )
  const asked = vi.spyOn(t.host, 'journalReads')
  expect(await slotSkipped([...newer, run])).toBe(true)
  const chats = asked.mock.calls.map(([chat]) => chat)
  expect(new Set(chats).size).toBe(chats.length)
  asked.mockRestore()

  t.clock(NOW + HOUR + 60_000)
  await t.limitTurn(await t.continued(2), 'b', NOW + HOUR + 61_000, NOW + 6 * HOUR)
  expect(await slotSkipped([run], 'chat')).toBe(true)
  t.clock(NOW + HOUR + 70_000)
  await t.limitTurn(
    await t.rig.workingSend({ fence: t.fence() }),
    'c',
    NOW + HOUR + 71_000,
    NOW + 6 * HOUR
  )
  const cut = (await t.journal.reads.usageLimitCut())!
  expect(await t.host.usageLimitContinue.disposition(SESSION, cut.turnItemId)).toBe('pending')
  expect(await slotSkipped([run], 'chat')).toBe(false)
})

it("skips the chat's slot when the run's prompt started into a person's turn that hit a limit, never after clear", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  let asleep = false
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup({ asRun: run, asleep: () => asleep })
  const fence = t.fence()
  await t.journal.write({
    kind: 'submission',
    input: {
      clientMessageId: 'person',
      body: hostTestMessage('hi'),
      fence,
      origin: 'client',
      handoverRecorded: true,
      payloadFingerprint: 'person'
    }
  })
  await t.rig.settleAccepted('person', 'p')
  await appendRunningTurn(t.journal, {
    fence,
    name: 'p',
    at: NOW + 400,
    userItemId: agentJournalSubmissionKey('person')
  })
  const turn = { provider: 'orca' as const, clientMessageId: 'p' }
  await t.journal.write({
    kind: 'dispatch',
    input: {
      clientMessageId: t.id,
      fence,
      state: 'accepted',
      providerIdentity: null,
      answeredInTurn: { turn, via: 'start' }
    }
  })
  await t.limitTurn('person', 'p', NOW + 500)
  const limits = t.host.usageLimitContinue
  const check = limits.disposition
  const failing = vi
    .spyOn(limits, 'disposition')
    .mockImplementationOnce(check)
    .mockRejectedValueOnce(new Error('busy'))
  expect(await slotSkipped([run], 'chat')).toBe(true)
  expect(failing).toHaveBeenCalledTimes(2)
  failing.mockRestore()
  asleep = true
  t.clock(NOW + 3 * HOUR)
  vi.setSystemTime(NOW + 3 * HOUR)
  expect(await limits.disposition(SESSION, agentJournalItemKey(turn))).toBe('pending')
  expect(await slotSkipped([run], 'chat')).toBe(true)

  vi.setSystemTime(NOW + 600)
  const clearedRun = { ...run, status: 'dispatch_failed' as const }
  expect(await slotSkipped([clearedRun], 'chat')).toBe(true)
  await clearChat(t)
  expect(await slotSkipped([clearedRun], 'chat')).toBe(false)
})
