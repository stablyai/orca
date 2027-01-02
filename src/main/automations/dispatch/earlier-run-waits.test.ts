import { afterEach, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { QueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendRunningTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { automationRunOperationId } from '../launch/automation-run-operation'
import {
  clearChat,
  HOUR,
  makeAutomationRun,
  setupLimitEvents,
  setupSlotWaits,
  slotSkipped
} from '../observation/limited-chat-run.test-fixture'

let activeRig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  await activeRig?.dispose()
  activeRig = undefined
})

async function setup(options?: Parameters<typeof setupSlotWaits>[0]) {
  const t = await setupSlotWaits(options)
  activeRig = t.rig
  return t
}

it('skips later slots while a run waits at a limit or behind a waiting card', async () => {
  const t = await setup()
  const done = makeAutomationRun({ status: 'completed', chatSessionId: SESSION })
  expect(await slotSkipped([done], 'chat')).toBe(false)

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
  const { offer, runs, dispatched } = setupLimitEvents()
  expect((await offer('ev-2'))?.id).toBe('run-ev-1')
  expect(dispatched).toEqual([])
  await t.limitTurn(t.id, 'a', NOW + 500)
  await t.host.usageLimitContinue.tick()
  expect((await offer('ev-3'))?.id).toBe('run-2')
  runs[1] = { ...runs[1]!, status: 'dispatched', chatSessionId: SESSION }
  const readsSpy = vi.spyOn(t.host, 'journalReads')
  expect((await offer('ev-4'))?.id).toBe('run-3')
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
  expect(await slotSkipped([...newer, run])).toBe(true)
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
