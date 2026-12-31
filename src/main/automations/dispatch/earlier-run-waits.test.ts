import { expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { appendRunningTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { foldAutomationEvent } from '../../persistence/scheduling-automations/automation-run-occurrence-folding'
import { runForEvent, type AutomationTriggerRunContext } from '../automation-trigger-runs'
import { earlierRunWaitsInChat } from './earlier-run-waits'
import { automationRunOperationId } from '../launch/automation-run-operation'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import {
  HOUR,
  makeAutomation,
  clearChat,
  makeAutomationRun,
  setup
} from '../observation/limited-chat-run.test-fixture'

/** Whether the schedule's next slot is skipped for these runs, newest first. */
const slotSkipped = (runs: readonly AutomationRun[], runsIn: 'new' | 'chat' = 'new') =>
  earlierRunWaitsInChat(
    { listAutomationRuns: () => runs },
    makeAutomation({
      bot: {
        botId: 'bot-1',
        runsIn,
        resultsTo: 'none',
        ...(runsIn === 'chat' ? { chat: { sessionId: SESSION } } : {})
      }
    }),
    { ok: false, error: 'unused' }
  )

it('skips later slots while a run waits at a limit, also for new-chat schedules and after a skip', async () => {
  const t = await setup(0)
  try {
    setStructuredAgentSessionHost(t.host)
    const waitingRun = makeAutomationRun({
      id: 'run-1',
      trigger: 'scheduled',
      status: 'dispatched',
      chatSessionId: SESSION
    })
    const priorSkip = makeAutomationRun({
      id: 'run-2',
      trigger: 'scheduled',
      status: 'skipped_unavailable',
      chatSessionId: null
    })
    const newChatBot: NonNullable<Automation['bot']> = {
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'none'
    }
    const unusedTarget: AutomationRunTargetResult = { ok: false, error: 'unused' }
    const asks = (bot?: Automation['bot'], runs: readonly AutomationRun[] = [waitingRun]) =>
      earlierRunWaitsInChat(
        { listAutomationRuns: () => runs },
        makeAutomation({ id: 'auto-1', bot }),
        unusedTarget
      )
    await t.host.usageLimitContinue.tick()
    expect(await asks()).toBe(false)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    expect(await asks()).toBe(true)
    expect(await asks(newChatBot)).toBe(true)
    expect(await asks(newChatBot, [priorSkip, waitingRun])).toBe(true)
    t.clock(NOW + HOUR + 60_000)
    expect(await asks(newChatBot)).toBe(true)
    await t.continued(2)
    expect(await asks(newChatBot)).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

/** An event automation with one open run on PR#42 in the chat, and what each event starts. */
function eventRuns() {
  const now = NOW
  const automation = makeAutomation({
    id: 'auto-ev',
    name: 'PR watch',
    createdAt: now,
    dtstart: now,
    on: [{ id: 'tr-1', source: 'github', event: 'comment' }]
  })
  const state: Pick<PersistedState, 'automations' | 'automationRuns'> = {
    automations: [automation],
    automationRuns: [
      makeAutomationRun({
        id: 'run-ev-1',
        automationId: 'auto-ev',
        trigger: 'event',
        status: 'dispatched',
        chatSessionId: SESSION,
        scheduledFor: now,
        createdAt: now,
        event: {
          triggerId: 'tr-1',
          source: 'github',
          event: 'comment',
          key: 'ev-1',
          subject: 'PR#42',
          occurredAt: now
        }
      })
    ]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: foldAutomationEvent only reads and updates automations and automationRuns
  const persistedState = state as unknown as PersistedState
  const target: AutomationRunTargetResult = {
    ok: true,
    cwd: '/ws',
    bot: makeTestBot({ id: 'bot-1', name: 'Ada', chatSessionId: 'home-1' }),
    workspaceId: 'ws-1',
    runsIn: 'new'
  }
  const dispatched: string[] = []
  const ctx: AutomationTriggerRunContext = {
    store: {
      listAutomations: () => state.automations,
      listAutomationRuns: (id: string) =>
        state.automationRuns.filter((r) => r.automationId === id).toReversed(),
      parts: {
        automations: {
          getLatestAutomationOccurrence: () => null,
          getAutomationScheduleSpreadMs: () => 0
        }
      }
    },
    runs: {
      foldEvent: async (_id, runId, ev) =>
        foldAutomationEvent(
          {
            state: persistedState,
            flush: () => {},
            recordManualRun: () => {},
            getWorkspaceDisplayName: () => null
          },
          runId,
          ev
        ),
      createRun: async (_auto, scheduledFor, trigger = 'event', ev) => {
        const next = makeAutomationRun({
          id: `run-${state.automationRuns.length + 1}`,
          automationId: 'auto-ev',
          trigger,
          status: 'pending',
          chatSessionId: null,
          scheduledFor,
          createdAt: scheduledFor,
          event: ev
        })
        state.automationRuns.push(next)
        return next
      },
      updateRun: async () => {
        throw new Error('unexpected updateRun')
      },
      commitRun: async () => {
        throw new Error('unexpected commitRun')
      },
      repeatSkip: async () => null,
      advanceNextRun: async () => automation
    },
    wakeGateDelayMs: 0,
    inLane: (_id, op) => op(),
    describeRefusal: async () => null,
    resolveTarget: () => target,
    dispatch: async (_a, run) => {
      dispatched.push(run.id)
      return run
    },
    launch: () => {},
    once: null
  }
  const ev = (key: string) => ({
    triggerId: 'tr-1',
    source: 'github' as const,
    event: 'comment' as const,
    key,
    subject: 'PR#42',
    occurredAt: NOW
  })
  const offer = (key: string) => runForEvent(ctx, 'auto-ev', ev(key))
  return { state, dispatched, offer }
}

it('starts a new run for an event during a limit wait instead of folding into the waiting run', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const t = await setup(0)
  try {
    setStructuredAgentSessionHost(t.host)
    const { state, dispatched, offer } = eventRuns()
    // While actively working (not waiting at a limit), the event still folds.
    const folded = await offer('ev-2')
    expect(folded?.id).toBe('run-ev-1')
    expect(dispatched).toEqual([])

    // Once waiting at a usage limit, a new event gets its own run.
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    const fresh = await offer('ev-3')
    expect(fresh?.id).toBe('run-2')
    expect(dispatched).toEqual(['run-2'])

    // Even with many waiting runs on the same subject, admitting the next event reads only one chat.
    state.automationRuns[1] = {
      ...state.automationRuns[1]!,
      status: 'dispatched',
      chatSessionId: SESSION
    }
    const readsSpy = vi.spyOn(t.host, 'journalReads')
    const third = await offer('ev-4')
    expect(third?.id).toBe('run-3')
    expect(readsSpy).toHaveBeenCalledTimes(1)
    readsSpy.mockRestore()
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
    vi.useRealTimers()
  }
})

it("gives a new event its own run when the open run's chat cannot be read", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const t = await setup(0)
  try {
    setStructuredAgentSessionHost(t.host)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const { state, dispatched, offer } = eventRuns()
    const reads = vi.spyOn(t.host, 'journalReads').mockRejectedValue(new Error('busy'))
    expect((await offer('ev-2'))?.id).toBe('run-2')
    reads.mockRestore()
    state.automationRuns.pop()
    setStructuredAgentSessionHost(null)
    expect((await offer('ev-3'))?.id).toBe('run-2')
    expect(dispatched).toEqual(['run-2', 'run-2'])
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
    vi.useRealTimers()
  }
})

it("skips the chat's slots through the run's second limit, never for another message's", async () => {
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0, undefined, { asRun: run })
  try {
    setStructuredAgentSessionHost(t.host)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    expect(await slotSkipped([run], 'chat')).toBe(true)
    t.clock(NOW + HOUR + 60_000)
    const next = await t.continued(2)
    await t.turn(next, 'b', 'limit', NOW + HOUR + 61_000, NOW + 6 * HOUR)
    expect(await slotSkipped([run], 'chat')).toBe(true)

    t.clock(NOW + HOUR + 70_000)
    const other = await t.rig.workingSend({ fence: t.fence() })
    await t.turn(other, 'c', 'limit', NOW + HOUR + 71_000, NOW + 6 * HOUR)
    const cut = (await t.cut())!
    expect(await t.host.usageLimitContinue.disposition(SESSION, cut.turnItemId)).toBe('pending')
    expect(await slotSkipped([run], 'chat')).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it('skips a slot for an older waiting run behind a newer failed one', async () => {
  const waiting = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0, undefined, { asRun: waiting })
  try {
    setStructuredAgentSessionHost(t.host)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const failed = { id: 'run-2', status: 'dispatch_failed' } as const
    const elsewhere = makeAutomationRun({ ...failed, chatSessionId: 'other-chat' })
    expect(await slotSkipped([elsewhere, waiting])).toBe(true)
    const sameChat = makeAutomationRun({ ...failed, chatSessionId: SESSION })
    expect(await slotSkipped([sameChat, waiting], 'chat')).toBe(true)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it('skips slots and keeps events apart while a signed-out account hides the wait', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  let pick = -1
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(1, undefined, { pick: () => pick, asRun: run })
  try {
    setStructuredAgentSessionHost(t.host)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const next = await t.continued(2)
    pick = 2
    await t.turn(next, 'b', 'out', NOW + 2000)
    await t.host.usageLimitContinue.tick()
    expect(await slotSkipped([run])).toBe(true)
    expect(await slotSkipped([run], 'chat')).toBe(true)
    expect((await eventRuns().offer('ev-2'))?.id).toBe('run-2')

    // Its account is back in use: the chat gives up, so nothing waits any more.
    pick = 1
    await t.host.usageLimitContinue.tick()
    expect(await slotSkipped([run])).toBe(false)
    expect(await slotSkipped([run], 'chat')).toBe(false)
    expect((await eventRuns().offer('ev-3'))?.id).toBe('run-ev-1')
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
    vi.useRealTimers()
  }
})

it("skips a shared chat's slot behind a waiting card when its limit cannot be read", async () => {
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0)
  try {
    setStructuredAgentSessionHost(t.host)
    const { journal } = await t.host.conversation(SESSION)
    await journal.queuedMessages.insert({
      messageId: automationRunOperationId(run, 'run-message'),
      body: { ...hostTestMessage('Check status'), origin: 'automation-run' },
      unattended: true,
      deliveryMode: 'queue'
    })
    vi.spyOn(t.host, 'journalReads').mockResolvedValue({
      ...journal.reads,
      usageLimitSweepCut: async () => {
        throw new Error('busy')
      }
    })
    expect(await slotSkipped([run], 'chat')).toBe(true)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it('finds the waiting run behind any number of newer open ones', async () => {
  const waiting = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0, undefined, { asRun: waiting })
  try {
    setStructuredAgentSessionHost(t.host)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const newer = Array.from({ length: 24 }, (_, i) =>
      makeAutomationRun({ id: `newer-${i}`, chatSessionId: `chat-${i % 12}` })
    )
    const asked = vi.spyOn(t.host, 'journalReads')
    expect(await slotSkipped([...newer, waiting])).toBe(true)
    const chats = asked.mock.calls.map(([chat]) => chat)
    expect(new Set(chats).size).toBe(chats.length)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it("skips the chat's slot when the run's prompt started into a person's turn that then hit a limit", async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  let asleep = false
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0, undefined, { asRun: run, asleep: () => asleep })
  try {
    setStructuredAgentSessionHost(t.host)
    const { journal } = await t.host.conversation(SESSION)
    const fence = t.fence()
    await journal.write({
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
    const userItemId = agentJournalSubmissionKey('person')
    await appendRunningTurn(journal, { fence, name: 'p', at: NOW + 400, userItemId })
    const turn = { provider: 'orca' as const, clientMessageId: 'p' }
    await journal.write({
      kind: 'dispatch',
      input: {
        clientMessageId: t.id,
        fence,
        state: 'accepted',
        providerIdentity: null,
        answeredInTurn: { turn, via: 'start' }
      }
    })
    await t.turn('person', 'p', 'limit', NOW + 500)
    // The chat's own check sees this turn first; only the run's own check fails to read.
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
    expect(await t.host.usageLimitContinue.disposition(SESSION, agentJournalItemKey(turn))).toBe(
      'pending'
    )
    expect(await slotSkipped([run], 'chat')).toBe(true)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
    vi.useRealTimers()
  }
})

it('opens no chat for a slot when no run is open in it', async () => {
  const done = makeAutomationRun({ status: 'completed', chatSessionId: SESSION })
  const t = await setup(0)
  try {
    setStructuredAgentSessionHost(t.host)
    const opened = [vi.spyOn(t.host, 'journalReads'), vi.spyOn(t.host, 'conversation')]
    expect(await slotSkipped([done], 'chat')).toBe(false)
    expect(opened.map((spy) => spy.mock.calls.length)).toEqual([0, 0])
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it('skips no slot in the chat for a usage limit from before it was cleared', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const run = makeAutomationRun({ chatSessionId: SESSION, status: 'dispatch_failed' })
  const t = await setup(0, undefined, { asRun: run })
  try {
    setStructuredAgentSessionHost(t.host)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    expect(await slotSkipped([run], 'chat')).toBe(true)
    await clearChat(t)
    expect(await slotSkipped([run], 'chat')).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
    vi.useRealTimers()
  }
})
