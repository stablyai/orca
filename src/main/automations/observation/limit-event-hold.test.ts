import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import { readTestJournalSnapshot } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-store'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { manualPickChat } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import {
  completeTurn,
  reading
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import {
  appendFailedTurn,
  appendRunningTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import * as telemetryClient from '../../telemetry/client'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { earlierRunWaitsInChat } from '../dispatch/earlier-run-waits'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { createLimitFollower } from './limit-continuation'
import { HOUR, makeAutomation, makeAutomationRun } from './limited-chat-run.test-fixture'

const EVENT_SEND = { internal: true, origin: 'automation-run' } as const

const dispatchLabel = ([{ body }]: [{ body: AgentJournalMessageItem }]) =>
  body.blocks.flatMap((block) => (block.type === 'text' ? block.text.split('\n') : [])).at(-1)!

async function completeAnswer(
  rig: QueuedMessageTestRig,
  msg: string,
  name: string,
  at: number,
  answer: string
) {
  const { journal } = await rig.host.conversation(SESSION)
  const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence
  const userItemId = agentJournalSubmissionKey(msg)
  await appendRunningTurn(journal, { fence, name, at, userItemId })
  await rig.settleAccepted(msg, name)
  const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: name })
  await journal.appendItem(
    { provider: 'orca', clientMessageId: `${name}-r` },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: answer }] },
    { fence, turnScope: { kind: 'turn', turnItemId } }
  )
  await journal.appendItem(
    { provider: 'orca', clientMessageId: name },
    {
      kind: 'turn',
      turnId: name,
      providerTurnId: name,
      state: 'completed',
      outcome: 'success',
      startedAt: at,
      completedAt: at,
      userItemId
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const { clientDelivery } = rig.host.collaboratorsForTests()
  clientDelivery.publishJournal(SESSION, journal)
  await clientDelivery.drainStatusWrites()
}

async function pressManualContinue(rig: QueuedMessageTestRig, fence: () => number) {
  const cut = (await (await rig.host.conversation(SESSION)).journal.reads.usageLimitCut())!
  const fields = {
    body: hostTestMessage('Continue'),
    usageLimitContinuationOfTurnItemId: cut.turnItemId
  }
  expect(
    await rig.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...rig.envelope(fields, 'agentSession.send', hostTestOperationId()),
        expectedRuntimeFence: fence()
      },
      ...fields,
      userSend: true
    })
  ).toMatchObject({ ok: true, value: { submission: expect.anything() } })
}

async function queueSlot(journal: AgentSessionJournal, id: string) {
  const slot = makeAutomationRun({ id, trigger: 'scheduled', chatSessionId: SESSION })
  await journal.queuedMessages.insert({
    messageId: automationRunOperationId(slot, 'run-message'),
    body: { ...hostTestMessage('slot 1'), origin: 'automation-run' },
    unattended: true,
    deliveryMode: 'queue'
  })
  return () =>
    earlierRunWaitsInChat(
      { listAutomationRuns: () => [slot] },
      makeAutomation({
        bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'none', chat: { sessionId: SESSION } }
      }),
      { ok: false, error: 'The slot names its own chat.' }
    )
}

function watchEventRun(
  host: QueuedMessageTestRig['host'],
  runId: string,
  send: { sessionId: string; clientMessageId: string; fingerprint: string }
) {
  const bot = makeTestBot({ id: 'bot-1', name: 'Ada', agent: 'codex', chatSessionId: SESSION })
  return watchAndDeliverBotRun({
    turns: watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host }),
    send: { ...send },
    results: {
      deliver: async ({ ended }) =>
        'outcome' in ended && ended.outcome === 'success'
          ? {
              status: 'completed',
              outputSnapshot: {
                format: 'plain_text',
                content: ended.message,
                capturedAt: NOW,
                truncated: false
              }
            }
          : { status: 'dispatch_failed' }
    },
    sessions: { release: async () => {} },
    automation: makeAutomation({
      agentId: 'codex',
      bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'none' }
    }),
    run: makeAutomationRun({ id: runId, trigger: 'event', chatSessionId: SESSION }),
    bot,
    runsIn: 'chat',
    resultsTo: 'none',
    ownsConversation: false
  })
}

async function firstSendOf(journal: AgentSessionJournal) {
  const [first] = (await readTestJournalSnapshot(journal)).submissions
  return {
    sessionId: SESSION,
    clientMessageId: first!.clientMessageId,
    fingerprint: first!.payloadFingerprint
  }
}

it('runs ten automation events once each in order across a mid-wait restart with real runs', async () => {
  const { current, fence, journal, pass, queueAgent } = await manualPickChat({
    model: null,
    read: true
  })
  const firstSend = await firstSendOf(await journal())
  const sends = []
  let from = 0
  for (let i = 1; i <= 10; i += 1) {
    if (i === 6) {
      await current.crashRestartHostFromDisk()
      await current.host.tabs.setSessionTabVisibility(SESSION, true)
      from = current.dispatch.mock.calls.length
    }
    const id = await queueAgent(`ev-${i}`, { ...EVENT_SEND, fence: fence() })
    const card = await (await journal()).queuedMessages.get(id)
    sends.push({ sessionId: SESSION, clientMessageId: id, fingerprint: card!.fingerprint })
  }
  const run0 = watchEventRun(current.host, 'run-0', firstSend)
  const eventRuns = sends.map((send, i) => watchEventRun(current.host, `run-${i + 1}`, send))
  await eventually(async () => {
    await pass(HOUR + 60_000, reading(0, NOW + HOUR + 60_000))
    if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      current.proveOpen()
    }
    expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(from + 1)
  })
  for (let i = 0; i <= 10; i += 1) {
    await eventually(() =>
      expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(from + i + 1)
    )
    const call = current.dispatch.mock.calls[from + i]!
    await completeAnswer(
      current,
      call[0].clientMessageId,
      `turn-${i}`,
      NOW + HOUR + 60_500 + i,
      i === 0 ? 'answer 0' : `answer ${dispatchLabel(call)}`
    )
  }
  expect(current.dispatch.mock.calls.slice(from)).toHaveLength(11)
  expect(current.dispatch.mock.calls.slice(from + 1).map(dispatchLabel)).toEqual(
    Array.from({ length: 10 }, (_, i) => `ev-${i + 1}`)
  )
  expect(await run0).toMatchObject({ status: 'completed', outputSnapshot: { content: 'answer 0' } })
  expect((await Promise.all(eventRuns)).map((r) => [r.status, r.outputSnapshot?.content])).toEqual(
    Array.from({ length: 10 }, (_, i) => ['completed', `answer ev-${i + 1}`])
  )
})

it.each(['manual Continue', 'typed Continue'] as const)(
  'handles %s after a limit and then runs the held automation event',
  async (kind) => {
    const trackSpy = vi.spyOn(telemetryClient, 'track').mockImplementation(() => true)
    onTestFinished(() => trackSpy.mockRestore())
    const { current, host, fence, journal, queueAgent } = await manualPickChat({ model: null })
    const firstSend = await firstSendOf(await journal())
    const watched =
      kind === 'manual Continue'
        ? watchEventRun(host, 'run-1', firstSend)
        : watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host }).next({
            ...firstSend
          })
    await queueAgent('ev-held', { ...EVENT_SEND, fence: fence() })
    const from = current.dispatch.mock.calls.length
    if (kind === 'manual Continue') {
      await pressManualContinue(current, fence)
    } else {
      expect(await current.send('Continue', undefined, { fence: fence() }).result).toMatchObject({
        ok: true,
        value: { submission: expect.anything() }
      })
    }
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(from + 1))
    await completeAnswer(
      current,
      current.dispatch.mock.calls[from]![0].clientMessageId,
      'reply',
      NOW + 2000,
      'answer reply'
    )
    if (kind === 'manual Continue') {
      expect(await watched).toMatchObject({
        status: 'completed',
        outputSnapshot: { content: 'answer reply' }
      })
      expect(trackSpy).toHaveBeenCalledWith('automation_limit_run_ended', {
        provider: 'codex',
        run: 'bot',
        result: 'completed',
        way: 'manual'
      })
    } else {
      expect(await watched).toMatchObject({ outcome: 'failure' })
    }
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(from + 2))
    expect(dispatchLabel(current.dispatch.mock.calls[from + 1]!)).toBe('ev-held')
  }
)

it('reports a run that switched and then gave up as wait, while keeping manual', async () => {
  const { host, journal } = await manualPickChat({ model: null, continueOn: false })
  const [saved] = (await readTestJournalSnapshot(await journal())).submissions
  const reads = await host.journalReads(SESSION)
  let cont: NonNullable<typeof saved> = { ...saved!, origin: 'host' }
  vi.spyOn(host, 'journalReads').mockResolvedValue({ ...reads, turnContinuation: async () => cont })
  const sw = vi.spyOn(host.usageLimitContinue, 'awaitLimitSwitch')
  const disp = vi.spyOn(host.usageLimitContinue, 'disposition')

  sw.mockResolvedValueOnce('held').mockResolvedValueOnce(null)
  disp.mockResolvedValueOnce('pending').mockResolvedValueOnce('ended')
  const switched = createLimitFollower(host, SESSION)
  await switched.after('t1', 'orig')
  expect(switched.followed).toBe('switch')
  await switched.after('t2', cont.clientMessageId)
  expect(switched.followed).toBe('wait')

  cont = saved!
  sw.mockResolvedValue(null)
  disp.mockResolvedValue('ended')
  const manual = createLimitFollower(host, SESSION)
  await manual.after('t1', 'orig')
  expect(manual.followed).toBe('manual')
  await manual.after('t2', saved!.clientMessageId)
  expect(manual.followed).toBe('manual')
})

it('skips later schedule slots behind a limit across crashes, but not when closed, asleep, or Stopped', async () => {
  const { current, fence, journal, waits } = await manualPickChat({ continueOn: false })
  setStructuredAgentSessionHost(current.host)
  onTestFinished(() => setStructuredAgentSessionHost(null))
  const asks = await queueSlot(await journal(), 'run-slot-crash')
  expect(await asks()).toBe(true)

  waits.asleep = true
  expect(await asks()).toBe(false)
  waits.asleep = false

  for (const _crash of [1, 2]) {
    await current.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(current.host)
    await current.host.tabs.setSessionTabVisibility(SESSION, true)
    expect((await (await journal()).queuedMessages.pauses()).map((p) => p.reason)).toEqual([
      'failed',
      'restarted'
    ])
    expect(await asks()).toBe(true)
  }

  await current.host.tabs.setSessionTabVisibility(SESSION, false)
  expect(await asks()).toBe(false)
  await current.host.tabs.setSessionTabVisibility(SESSION, true)
  expect(await asks()).toBe(true)

  await (await journal()).appendStopEvent({ reason: 'user-stop' }, fence())
  expect(await asks()).toBe(false)
})

it('lets later schedule slots run behind a usage limit with neither reset nor end time, before and after a crash', async () => {
  const { current, journal, fence, pass } = await manualPickChat({
    reset: null,
    endUnknown: true,
    continueOn: false
  })
  setStructuredAgentSessionHost(current.host)
  onTestFinished(() => setStructuredAgentSessionHost(null))
  const asks = await queueSlot(await journal(), 'run-slot-untimed')
  expect(await asks()).toBe(false)
  await current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(current.host)
  await current.host.tabs.setSessionTabVisibility(SESSION, true)
  for (const day of [1, 2, 3]) {
    await pass(day * 24 * HOUR)
    expect(await asks()).toBe(false)
  }
  expect(
    await current.send('slot 2', undefined, { ...EVENT_SEND, fence: fence() }).result
  ).toMatchObject({ ok: true, value: { submission: expect.anything() } })
})

it.each(['manual Continue', 'reset'] as const)(
  'keeps automation runs held on a hand-picked account until %s',
  async (release) => {
    const { current, fence, journal, pickB, pass } = await manualPickChat({
      switchingOn: false,
      continueOn: false
    })
    const j = await journal()
    const sendEvent = async (text: string) => {
      const sent = await current.send(text, undefined, { ...EVENT_SEND, fence: fence() }).result
      if (!sent.ok || !('queued' in sent.value)) {
        throw new Error(`Expected ${text} to queue`)
      }
      return sent.value.queued.messageId
    }
    const draft = release === 'reset' ? hostTestOperationId() : null
    if (draft) {
      await j.queuedMessages.insert({
        messageId: draft,
        body: hostTestMessage('my draft'),
        unattended: false,
        deliveryMode: 'queue'
      })
    }
    const ev1 = await sendEvent('ev1')
    const from = current.dispatch.mock.calls.length
    await pickB(1_000)
    expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
    expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
    expect(await current.handoff(ev1)).toBeUndefined()
    const ev2 = await sendEvent('ev2')
    expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
    expect(current.dispatch.mock.calls.slice(from)).toEqual([])

    if (release === 'manual Continue') {
      await pressManualContinue(current, fence)
      await eventually(() => expect(current.dispatch.mock.calls.length).toBe(from + 1))
      await completeTurn(
        current,
        j,
        fence,
        current.dispatch.mock.calls[from]![0].clientMessageId,
        NOW + 30_001,
        'hand'
      )
      for (const [i, card] of [ev1, ev2].entries()) {
        await eventually(async () =>
          expect((await current.handoff(card))?.handedOverAt).toBeDefined()
        )
        await completeTurn(
          current,
          j,
          fence,
          await current.handoffId(card),
          NOW + 30_002 + i,
          `ev-${i}`
        )
      }
      expect(current.dispatch.mock.calls.slice(from).map(dispatchLabel)).toEqual([
        'Continue',
        'ev1',
        'ev2'
      ])
    } else {
      await pass(3_660_000, reading(0, NOW + 3_660_000))
      await pass(3_680_000, reading(0, NOW + 3_680_000))
      await eventually(async () => expect((await current.handoff(ev1))?.handedOverAt).toBeDefined())
      await completeTurn(current, j, fence, await current.handoffId(ev1), NOW + 3_680_001, 'ev-1')
      await eventually(async () => expect((await current.handoff(ev2))?.handedOverAt).toBeDefined())
      expect(current.dispatch.mock.calls.slice(from).map(dispatchLabel)).toEqual(['ev1', 'ev2'])
      expect(await j.queuedMessages.get(draft!)).toMatchObject({ state: 'waiting' })
    }
  }
)

it.each(['closed chat', 'sleeping workspace', 'untimed limit', 'non-limit failure'] as const)(
  'does not hold an automation event in a %s',
  async (kind) => {
    const { current, fence, journal, waits } = await manualPickChat(
      kind === 'untimed limit' ? { reset: null, endUnknown: true } : {}
    )
    if (kind === 'closed chat') {
      await current.host.tabs.setSessionTabVisibility(SESSION, false)
    } else if (kind === 'sleeping workspace') {
      waits.asleep = true
    } else if (kind === 'non-limit failure') {
      const mine = current.send('mine', undefined, { fence: fence() })
      expect(await mine.result).toMatchObject({ ok: true })
      await current.settleAccepted(mine.id, 'boom')
      await appendFailedTurn(
        await journal(),
        {
          fence: fence(),
          name: 'boom',
          userItemId: agentJournalSubmissionKey(mine.id),
          at: NOW + 1
        },
        agentSessionFailureFact('providerExited')
      )
    }
    expect(
      await current.send('ev', undefined, { ...EVENT_SEND, fence: fence() }).result
    ).toMatchObject({ ok: true, value: { submission: expect.anything() } })
  }
)
