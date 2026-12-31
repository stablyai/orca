import { expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { deliverBotRunResult } from '../../bots/runs/bot-run-results'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { manualPickChat } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import {
  completeTurn,
  reading
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-store'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as telemetryClient from '../../telemetry/client'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { earlierRunWaitsInChat } from '../dispatch/earlier-run-waits'
import { automationRunOperationId } from '../launch/automation-run-operation'

const HOUR = 3_600_000

async function limitedBotChat() {
  let clock = NOW + 1000
  const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: '/A' }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: home },
    acquiredAccountHome: () => home,
    accountKey: () => home.path,
    now: () => clock,
    usageLimitAutoContinue: {
      accountWitness: () => home.path,
      isAccountSwitchingEnabled: () => false,
      launchAccountId: () => home.path,
      isAutomaticAccountSwitchingOn: () => false,
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  const { host } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  host.deps.launchAccountHome = async () => home
  await host.tabs.setSessionTabVisibility(SESSION, true)
  const fence = () => rig.store.getRecord(SESSION)!.lease.runtimeFence
  const id = await rig.workingSend()
  const { journal } = await host.conversation(SESSION)
  const send = {
    sessionId: SESSION,
    clientMessageId: id,
    fingerprint: (await journal.reads.submission(id))!.payloadFingerprint
  }
  const complete = async (
    liveHost: typeof host,
    msg: string,
    name: string,
    kind: 'limit' | 'ok',
    at: number,
    answer = `answer ${name}`
  ) => {
    const { journal: j } = await liveHost.conversation(SESSION)
    await appendRunningTurn(j, {
      fence: fence(),
      name,
      at,
      userItemId: agentJournalSubmissionKey(msg)
    })
    await rig.settleAccepted(msg, name)
    if (kind === 'limit') {
      await appendUsageLimitedTurn(j, {
        fence: fence(),
        name,
        at,
        userItemId: agentJournalSubmissionKey(msg),
        resetsAt: NOW + HOUR
      })
    } else {
      const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: name })
      await j.appendItem(
        { provider: 'orca', clientMessageId: `${name}-r` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: answer }] },
        { fence: fence(), turnScope: { kind: 'turn', turnItemId } }
      )
      await j.appendItem(
        { provider: 'orca', clientMessageId: name },
        {
          kind: 'turn',
          turnId: name,
          providerTurnId: name,
          state: 'completed',
          outcome: 'success',
          startedAt: at,
          completedAt: at,
          userItemId: agentJournalSubmissionKey(msg)
        },
        { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    liveHost.collaboratorsForTests().clientDelivery.publishJournal(SESSION, j)
    await liveHost.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  return {
    rig,
    host,
    id,
    send,
    fence,
    home,
    complete,
    clock: (t: number) => {
      clock = t
    }
  }
}

function botAutomation(bot: AutomationBotTarget): Automation {
  return {
    id: 'auto-ev',
    name: 'Events',
    prompt: '',
    agentId: 'claude',
    bot,
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: null,
    baseBranch: null,
    timezone: 'UTC',
    rrule: '',
    dtstart: NOW,
    enabled: true,
    nextRunAt: NOW,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: NOW,
    updatedAt: NOW
  }
}

function automationRun(fields: Pick<AutomationRun, 'id' | 'trigger'>): AutomationRun {
  return {
    automationId: 'auto-ev',
    title: 'Events run',
    scheduledFor: NOW,
    status: 'dispatched',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: SESSION,
    terminalSessionId: null,
    outputSnapshot: null,
    usage: null,
    error: null,
    startedAt: NOW,
    dispatchedAt: NOW,
    createdAt: NOW,
    ...fields
  }
}

/** Queues a schedule slot's prompt in the chat; asks whether that slot still waits there. */
async function queueSlot(journal: AgentSessionJournal, id: string) {
  const slot = automationRun({ id, trigger: 'scheduled' })
  await journal.queuedMessages.insert({
    messageId: automationRunOperationId(slot, 'run-message'),
    body: { ...hostTestMessage('slot 1'), origin: 'automation-run' },
    unattended: true,
    deliveryMode: 'queue'
  })
  return () =>
    earlierRunWaitsInChat(
      { listAutomationRuns: () => [slot] },
      botAutomation({
        botId: 'bot-1',
        runsIn: 'chat',
        resultsTo: 'none',
        chat: { sessionId: SESSION }
      }),
      { ok: false, error: 'The slot names its own chat.' }
    )
}

function watchEventRun(
  host: Awaited<ReturnType<typeof limitedBotChat>>['host'],
  runId: string,
  send: { sessionId: string; clientMessageId: string; fingerprint: string }
) {
  const bot = makeTestBot({ id: 'bot-1', name: 'Ada', agent: 'claude', chatSessionId: SESSION })
  const automation = botAutomation({ botId: bot.id, runsIn: 'chat', resultsTo: 'none' })
  const run = automationRun({ id: runId, trigger: 'event' })
  return watchAndDeliverBotRun({
    turns: watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host }),
    send: { ...send },
    results: {
      deliver: (result) =>
        deliverBotRunResult(
          {
            sendToChat: async () => {},
            noteToChat: async () => {},
            homeOf: () => 'owner',
            postAsBot: async () => ({ ok: true, value: {} }),
            cloudSignedOut: () => false,
            noteToRun: async () => {},
            replyInThread: async () => ({ ok: true, value: {} }),
            turnForOf: async () => 'owner',
            notify: () => {}
          },
          result
        )
    },
    sessions: { release: async () => {} },
    automation,
    run,
    bot,
    runsIn: 'chat',
    resultsTo: 'none',
    ownsConversation: false
  })
}

const dispatchLabel = ([{ body }]: [{ body: AgentJournalMessageItem }]) =>
  body.blocks.flatMap((block) => (block.type === 'text' ? block.text.split('\n') : [])).at(-1)!

it('runs ten automation events once each in order across a mid-wait restart with real runs', async () => {
  const t = await limitedBotChat()
  try {
    const queueEvent = async (liveHost: typeof t.host, index: number) => {
      const sent = t.rig.send(`ev-${index}`, 'queue-if-active', {
        internal: true,
        origin: 'automation-run',
        fence: t.fence()
      })
      expect(await sent.result).toMatchObject({ ok: true, value: { queued: expect.anything() } })
      const card = await (await liveHost.conversation(SESSION)).journal.queuedMessages.get(sent.id)
      return { sessionId: SESSION, clientMessageId: sent.id, fingerprint: card!.fingerprint }
    }

    await t.complete(t.host, t.id, 'a', 'limit', NOW + 500)
    const sends: {
      index: number
      send: { sessionId: string; clientMessageId: string; fingerprint: string }
    }[] = []
    for (let i = 1; i <= 5; i += 1) {
      sends.push({ index: i, send: await queueEvent(t.host, i) })
    }

    await t.rig.crashRestartHostFromDisk()
    const { host } = t.rig
    host.deps.launchAccountHome = async () => t.home
    await host.tabs.setSessionTabVisibility(SESSION, true)
    const from = t.rig.dispatch.mock.calls.length
    for (let i = 6; i <= 10; i += 1) {
      sends.push({ index: i, send: await queueEvent(host, i) })
    }

    const run0 = watchEventRun(host, 'run-0', t.send)
    const eventRuns = sends.map(({ index, send }) => watchEventRun(host, `run-${index}`, send))

    t.clock(NOW + HOUR + 60_000)
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      if (host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        t.rig.proveOpen()
      }
      expect(t.rig.dispatch.mock.calls.length).toBeGreaterThanOrEqual(from + 1)
    })

    await t.complete(
      host,
      t.rig.dispatch.mock.calls[from]![0].clientMessageId,
      'cont',
      'ok',
      NOW + HOUR + 60_500,
      'answer 0'
    )
    for (let i = 1; i <= 10; i += 1) {
      await eventually(() =>
        expect(t.rig.dispatch.mock.calls.length).toBeGreaterThanOrEqual(from + i + 1)
      )
      const call = t.rig.dispatch.mock.calls[from + i]!
      const label = dispatchLabel(call)
      await t.complete(
        host,
        call[0].clientMessageId,
        `turn-${i}`,
        'ok',
        NOW + HOUR + 60_500 + i,
        `answer ${label}`
      )
    }

    expect(t.rig.dispatch.mock.calls.slice(from)).toHaveLength(11)
    expect(t.rig.dispatch.mock.calls.slice(from + 1).map(dispatchLabel)).toEqual(
      Array.from({ length: 10 }, (_, i) => `ev-${i + 1}`)
    )
    expect(await run0).toMatchObject({
      status: 'completed',
      outputSnapshot: { content: 'answer 0' }
    })
    const results = await Promise.all(eventRuns)
    expect(results.map((r) => [r.status, r.outputSnapshot?.content])).toEqual(
      Array.from({ length: 10 }, (_, i) => ['completed', `answer ev-${i + 1}`])
    )
  } finally {
    await t.rig.dispose()
  }
})

it('keeps the waiting run on manual Continue (tagging manual telemetry), while a typed message ends it', async () => {
  const trackSpy = vi.spyOn(telemetryClient, 'track').mockImplementation(() => true)
  const t1 = await limitedBotChat()
  try {
    const watched = watchEventRun(t1.host, 'run-1', t1.send)
    await t1.complete(t1.host, t1.id, 'a', 'limit', NOW + 500)
    const ev = await t1.rig.send('ev-held', 'queue-if-active', {
      internal: true,
      origin: 'automation-run',
      fence: t1.fence()
    }).result
    expect(ev).toMatchObject({ ok: true, value: { queued: expect.anything() } })
    const cut = (await (await t1.host.conversation(SESSION)).journal.reads.usageLimitCut())!
    const from1 = t1.rig.dispatch.mock.calls.length
    const fields = {
      body: hostTestMessage('Continue'),
      usageLimitContinuationOfTurnItemId: cut.turnItemId
    }
    const pressed = await t1.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...t1.rig.envelope(fields, 'agentSession.send', hostTestOperationId()),
        expectedRuntimeFence: t1.fence()
      },
      ...fields,
      userSend: true
    })
    expect(pressed).toMatchObject({ ok: true, value: { submission: expect.anything() } })
    await eventually(() => expect(t1.rig.dispatch.mock.calls.length).toBe(from1 + 1))
    await t1.complete(
      t1.host,
      t1.rig.dispatch.mock.calls[from1]![0].clientMessageId,
      'hand',
      'ok',
      NOW + 2000,
      'answer hand'
    )
    expect(await watched).toMatchObject({
      status: 'completed',
      outputSnapshot: { content: 'answer hand' }
    })
    expect(trackSpy).toHaveBeenCalledWith('automation_limit_run_ended', {
      provider: 'claude',
      run: 'bot',
      result: 'completed',
      way: 'manual'
    })
    await eventually(() => expect(t1.rig.dispatch.mock.calls.length).toBe(from1 + 2))
    expect(dispatchLabel(t1.rig.dispatch.mock.calls[from1 + 1]!)).toBe('ev-held')
  } finally {
    trackSpy.mockRestore()
    await t1.rig.dispose()
  }

  const t2 = await limitedBotChat()
  try {
    const end = watchBotTurnEnds(t2.host, {
      waitForBackgroundWork: true,
      followsLimit: t2.host
    }).next({ ...t2.send })
    await t2.complete(t2.host, t2.id, 'a', 'limit', NOW + 500)
    const ev = await t2.rig.send('ev-after-typed', 'queue-if-active', {
      internal: true,
      origin: 'automation-run',
      fence: t2.fence()
    }).result
    expect(ev).toMatchObject({ ok: true, value: { queued: expect.anything() } })
    const from2 = t2.rig.dispatch.mock.calls.length
    const typed = t2.rig.send('Continue', undefined, { fence: t2.fence() })
    expect(await typed.result).toMatchObject({ ok: true, value: { submission: expect.anything() } })
    await eventually(() => expect(t2.rig.dispatch.mock.calls.length).toBe(from2 + 1))
    await t2.complete(t2.host, typed.id, 'typed', 'ok', NOW + 2000, 'answer typed')
    expect(await end).toMatchObject({ outcome: 'failure' })
    await eventually(() => expect(t2.rig.dispatch.mock.calls.length).toBe(from2 + 2))
    expect(dispatchLabel(t2.rig.dispatch.mock.calls[from2 + 1]!)).toBe('ev-after-typed')
  } finally {
    await t2.rig.dispose()
  }
})

it('skips later chat-schedule slots while an earlier slot card is held only by a usage limit', async () => {
  const t = await limitedBotChat()
  try {
    setStructuredAgentSessionHost(t.host)
    await t.complete(t.host, t.id, 'a', 'limit', NOW + 500)
    const { journal } = await t.host.conversation(SESSION)
    const asks = await queueSlot(journal, 'run-slot-1')
    expect(await asks()).toBe(true)

    await journal.appendStopEvent({ reason: 'user-stop' }, t.fence())
    expect(await asks()).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it('keeps skipping schedule slots behind a limit across two crashes and a reopened tab, but not after a Stop', async () => {
  const t = await limitedBotChat()
  try {
    await t.complete(t.host, t.id, 'a', 'limit', NOW + 500)
    const asks = await queueSlot((await t.host.conversation(SESSION)).journal, 'run-slot-crash')
    const journal = async () => (await t.rig.host.conversation(SESSION)).journal
    const reasons = async () =>
      (await (await journal()).queuedMessages.pauses()).map((pause) => pause.reason)
    for (const _crash of [1, 2]) {
      await t.rig.crashRestartHostFromDisk()
      t.rig.host.deps.launchAccountHome = async () => t.home
      setStructuredAgentSessionHost(t.rig.host)
      await t.rig.host.tabs.setSessionTabVisibility(SESSION, true)
      expect(await reasons()).toEqual(['failed', 'restarted'])
      expect(await asks()).toBe(true)
    }

    await t.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    expect(await asks()).toBe(false)
    await t.rig.host.tabs.setSessionTabVisibility(SESSION, true)
    expect(await reasons()).toEqual(['failed', 'restarted'])
    expect(await asks()).toBe(true)

    await (await journal()).appendStopEvent({ reason: 'user-stop' }, t.fence())
    expect(await asks()).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it.each(['no restart', 'a crash'])(
  'lets later schedule slots run behind a usage limit with neither reset nor end time, after %s',
  async (restart) => {
    const { current, journal, fence, pass } = await manualPickChat({
      reset: null,
      endUnknown: true,
      continueOn: false
    })
    setStructuredAgentSessionHost(current.host)
    try {
      const asks = await queueSlot(await journal(), 'run-slot-untimed')
      if (restart === 'a crash') {
        await current.crashRestartHostFromDisk()
        setStructuredAgentSessionHost(current.host)
        await current.host.tabs.setSessionTabVisibility(SESSION, true)
      }
      for (const day of [1, 2, 3]) {
        await pass(day * 24 * HOUR)
        expect(await asks()).toBe(false)
      }
      const next = await current.send('slot 2', undefined, {
        internal: true,
        origin: 'automation-run',
        fence: fence()
      }).result
      expect(next).toMatchObject({ ok: true, value: { submission: expect.anything() } })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  }
)

it('keeps automation runs held on a hand-picked account until Continue or the reset', async () => {
  const { current, host, fence, journal, pickB, pass } = await manualPickChat({
    switchingOn: false
  })
  const j = await journal()
  const sendEvent = async (text: string) => {
    const sent = await current.send(text, undefined, {
      internal: true,
      origin: 'automation-run',
      fence: fence()
    }).result
    if (!sent.ok || !('queued' in sent.value)) {
      throw new Error(`Expected ${text} to queue`)
    }
    return sent.value.queued.messageId
  }
  const ev1 = await sendEvent('ev1')
  const from = current.dispatch.mock.calls.length

  await pickB(1_000)
  expect(await pass(1_000, reading(0, NOW + 1_000))).toEqual([])
  expect(await pass(20_000, reading(0, NOW + 20_000))).toEqual([])
  const ev2 = await sendEvent('ev2')
  expect(await pass(30_000, reading(0, NOW + 30_000))).toEqual([])
  expect(current.dispatch.mock.calls.slice(from)).toEqual([])

  const cut = (await j.reads.usageLimitCut())!
  const fields = {
    body: hostTestMessage('Continue'),
    usageLimitContinuationOfTurnItemId: cut.turnItemId
  }
  const manual = await host.send(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope(fields, 'agentSession.send', hostTestOperationId()),
      expectedRuntimeFence: fence()
    },
    ...fields,
    userSend: true
  })
  expect(manual).toMatchObject({ ok: true, value: { submission: expect.anything() } })
  await eventually(() => expect(current.dispatch.mock.calls.length).toBe(from + 1))
  await completeTurn(
    current,
    j,
    fence,
    current.dispatch.mock.calls[from]![0].clientMessageId,
    NOW + 30_001,
    'hand'
  )

  for (const [index, card] of [ev1, ev2].entries()) {
    await eventually(async () => expect((await current.handoff(card))?.handedOverAt).toBeDefined())
    await completeTurn(
      current,
      j,
      fence,
      await current.handoffId(card),
      NOW + 30_002 + index,
      `ev-${index}`
    )
  }
  expect(current.dispatch.mock.calls.slice(from).map(dispatchLabel)).toEqual([
    'Continue',
    'ev1',
    'ev2'
  ])
})

it('releases automation runs on a hand-picked account once the reset passes with auto-continue off', async () => {
  const { current, fence, journal, pickB, pass } = await manualPickChat({
    switchingOn: false,
    continueOn: false
  })
  const j = await journal()
  const sent = await current.send('ev1', undefined, {
    internal: true,
    origin: 'automation-run',
    fence: fence()
  }).result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('Expected ev1 to queue')
  }
  const ev1 = sent.value.queued.messageId
  const from = current.dispatch.mock.calls.length
  await pickB(1_000)
  await pass(20_000, reading(0, NOW + 20_000))
  expect(await current.handoff(ev1)).toBeUndefined()

  await pass(3_660_000, reading(0, NOW + 3_660_000))
  await pass(3_680_000, reading(0, NOW + 3_680_000))
  await eventually(async () => expect((await current.handoff(ev1))?.handedOverAt).toBeDefined())
  expect(current.dispatch.mock.calls.slice(from)).toHaveLength(1)
  expect(await j.queuedMessages.get(ev1)).toMatchObject({ state: 'dispatched' })
})

it('does not hold an automation event in a closed chat', async () => {
  const { current, fence } = await manualPickChat({})
  await current.host.tabs.setSessionTabVisibility(SESSION, false)
  const sent = await current.send('ev-closed', undefined, {
    internal: true,
    origin: 'automation-run',
    fence: fence()
  }).result
  expect(sent).toMatchObject({ ok: true, value: { submission: expect.anything() } })
})

it('does not hold an automation event in a sleeping workspace', async () => {
  const { current, fence, waits } = await manualPickChat({})
  waits.asleep = true
  const sent = await current.send('ev-asleep', undefined, {
    internal: true,
    origin: 'automation-run',
    fence: fence()
  }).result
  expect(sent).toMatchObject({ ok: true, value: { submission: expect.anything() } })
})

it('does not skip later chat-schedule slots once the limited chat tab is closed', async () => {
  const { current, host, journal } = await manualPickChat({})
  setStructuredAgentSessionHost(host)
  try {
    const asks = await queueSlot(await journal(), 'run-slot-closed')
    await current.host.tabs.setSessionTabVisibility(SESSION, false)
    expect(await asks()).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
  }
})

it('does not hold an automation event behind a usage limit with neither reset nor end time', async () => {
  const { current, fence } = await manualPickChat({ reset: null, endUnknown: true })
  const sent = await current.send('ev-no-times', undefined, {
    internal: true,
    origin: 'automation-run',
    fence: fence()
  }).result
  expect(sent).toMatchObject({ ok: true, value: { submission: expect.anything() } })
})

it('does not skip later chat-schedule slots once the workspace sleeps after a slot was queued', async () => {
  const { host, journal, waits } = await manualPickChat({ continueOn: false })
  setStructuredAgentSessionHost(host)
  try {
    const asks = await queueSlot(await journal(), 'run-slot-asleep')
    expect(await asks()).toBe(true)

    waits.asleep = true
    expect(await asks()).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
  }
})
