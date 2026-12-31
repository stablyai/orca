import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { expect, it, vi } from 'vitest'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { QUEUED_RIG_CALLER } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { observeAutomationChatRun } from './runtime-chat-run-observer'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { deliverBotRunResult } from '../../bots/runs/bot-run-results'
import { botTurnStartFailureFlags } from '../../bots/turns/bot-turn-failure-fields'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendRunningTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { HOUR, makeAutomation, makeAutomationRun, setup } from './limited-chat-run.test-fixture'

it('keeps a scheduled bot post open for the answer after switching', async () => {
  const t = await setup(1)
  try {
    const end = t.bot()
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const next = await t.continued(2)
    await t.turn(next, 'b', 'ok', NOW + 2000)
    expect(await end).toMatchObject({ outcome: 'success', message: 'answer b' })
  } finally {
    await t.rig.dispose()
  }
})
it.each(['before the switch', 'after the switch', 'after a refusal'])(
  'starts nothing and keeps the run and handoff open for a pause %s, then goes on',
  async (when) => {
    let paused = false
    const t = await setup(when === 'after a refusal' ? 2 : 1, () => {
      paused ||= when === 'after the switch'
    })
    t.host.deps.chatPaused = () => paused
    const failed = agentJournalItemKey({ provider: 'orca', clientMessageId: 'a' })
    try {
      let ended = false
      const end = t.bot().finally(() => (ended = true))
      paused = when === 'before the switch'
      await t.turn(t.id, 'a', 'limit', NOW + 500)
      if (when === 'after a refusal') {
        const clientMessageId = await t.continued(2)
        t.clock(NOW + 5000)
        paused = true
        await t.host.mutations.settleLateDispatch({
          sessionId: SESSION,
          clientMessageId,
          state: 'rejected',
          ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn', {}), {
            surface: 'rejection'
          })
        })
      }
      const sent = t.rig.dispatch.mock.calls.length
      // Undefined is the notice that ends a handoff as failed.
      const notice = t.host.usageLimitContinue.noticeAt(SESSION, failed)
      // The first pass switches the account, the next ones would continue the chat.
      await t.host.usageLimitContinue.tick()
      await t.host.usageLimitContinue.tick()
      await t.host.usageLimitContinue.tick()
      expect(t.rig.dispatch).toHaveBeenCalledTimes(sent)
      expect(ended).toBe(false)
      expect(t.host.usageLimitContinue.switchHoldsEnd(SESSION, await t.cut())).toBe(false)
      paused = false
      const next = await t.continued(sent + 1)
      expect(await notice).toBe('moved')
      await t.turn(next, 'b', 'ok', NOW + 6000)
      expect(await end).toMatchObject({ outcome: 'success', message: 'answer b' })
    } finally {
      await t.rig.dispose()
    }
  }
)
for (const kind of ['notSignedIn', 'hostStopped'] as const) {
  it(`follows a refusal before account B starts: ${kind}`, async () => {
    const t = await setup(kind === 'notSignedIn' ? 2 : 1)
    try {
      const end = t.bot()
      await t.turn(t.id, 'a', 'limit', NOW + 500)
      const msg = await t.continued(2)
      t.clock(NOW + 5000)
      await t.host.mutations.settleLateDispatch({
        sessionId: SESSION,
        clientMessageId: msg,
        state: 'rejected',
        ...agentSessionFailureWords(agentSessionFailureFact(kind, {}), { surface: 'rejection' })
      })
      if (kind === 'notSignedIn') {
        const last = await t.continued(3)
        await t.turn(last, 'c', 'ok', NOW + 6000)
        expect(await end).toMatchObject({ outcome: 'success', message: 'answer c' })
      } else {
        const result = await end
        expect(result).toMatchObject({ outcome: 'failure', message: '', refused: true })
        if ('outcome' in result) {
          expect(botTurnStartFailureFlags(result)).toEqual({})
        }
      }
    } finally {
      await t.rig.dispose()
    }
  })
}

it('stops watching immediately during a switch and settles a held run when the hold ends', async () => {
  const t = await setup(0)
  const blocked = Promise.withResolvers<'stays'>()
  try {
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const limits = t.host.usageLimitContinue
    const entered = Promise.withResolvers<void>()
    vi.spyOn(limits, 'awaitLimitSwitch')
      .mockImplementationOnce(() => {
        entered.resolve()
        return blocked.promise
      })
      .mockResolvedValue('held')
    const watch = watchBotTurnEnds(t.host, { followsLimit: t.host })
    const cancelled = watch.next({ ...t.send }).catch(() => 'stopped')
    await entered.promise
    watch.dispose()
    await new Promise((resolve) => setImmediate(resolve))
    expect(await Promise.race([cancelled, 'still waiting'])).toBe('stopped')
    const held = Promise.withResolvers<void>()
    vi.spyOn(limits, 'disposition')
      .mockImplementationOnce(async () => {
        held.resolve()
        return 'pending'
      })
      .mockResolvedValue('ended')
    const end = t.bot()
    await held.promise
    limits.switchSettled(SESSION)
    expect(await end).toMatchObject({ outcome: 'failure' })
  } finally {
    blocked.resolve('stays')
    await t.rig.dispose()
  }
})
it('does not count a usage failure without auto-continue as a followed limit', async () => {
  const t = await setup(0, undefined, { enabled: false })
  try {
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    vi.spyOn(t.host.usageLimitContinue, 'awaitLimitSwitch').mockResolvedValue('stays')
    const result = await t.bot()
    expect(result).toMatchObject({ outcome: 'failure' })
    expect(result.followedLimit).toBeUndefined()
  } finally {
    await t.rig.dispose()
  }
})

const settledOrOpen = async <T>(p: Promise<T>): Promise<T | 'open'> => {
  await new Promise((resolve) => setImmediate(resolve))
  return Promise.race([p, 'open' as const])
}

function trackDispositionChecks(host: Awaited<ReturnType<typeof setup>>['host']) {
  let completed = 0
  const original = host.usageLimitContinue.disposition.bind(host.usageLimitContinue)
  vi.spyOn(host.usageLimitContinue, 'disposition').mockImplementation(async (...args) => {
    const result = await original(...args)
    completed += 1
    return result
  })
  return {
    awaitOpen: async <T>(p: Promise<T>, minCompleted = 1): Promise<T | 'open'> => {
      await eventually(() => expect(completed).toBeGreaterThanOrEqual(minCompleted))
      return settledOrOpen(p)
    }
  }
}

it.each([
  'overdue',
  'overdue while asleep',
  'overdue while paused',
  'five refusals',
  'unconfirmed send',
  'signed-out account picked again'
] as const)('ends a waiting run once and promptly when the chat gives up (%s)', async (reason) => {
  let asleep = false
  let paused = false
  let pick = -1
  const signedOut = reason === 'signed-out account picked again'
  const t = await setup(signedOut ? 1 : 0, undefined, {
    asleep: () => asleep,
    pick: () => pick
  })
  t.host.deps.chatPaused = () => paused
  try {
    const checks = trackDispositionChecks(t.host)
    let wakes = 0
    const stopWake = t.host.usageLimitContinue.onDispositionChange(() => {
      wakes += 1
    })
    const end = t.bot()
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    if (signedOut) {
      const next = await t.continued(2)
      pick = 2
      await t.turn(next, 'b', 'out', NOW + 2000)
      await t.host.usageLimitContinue.tick()
    }
    await t.host.usageLimitContinue.tick()
    const wakesAfterFirstPass = wakes
    await t.host.usageLimitContinue.tick()
    await t.host.usageLimitContinue.tick()
    // Unchanged waits must not wake listeners on every pass.
    expect(wakes).toBe(wakesAfterFirstPass)
    expect(await checks.awaitOpen(end, signedOut ? 2 : 1)).toBe('open')

    if (signedOut) {
      pick = 1
      await t.host.usageLimitContinue.tick()
    } else if (
      reason === 'overdue' ||
      reason === 'overdue while asleep' ||
      reason === 'overdue while paused'
    ) {
      if (reason === 'overdue while asleep') {
        asleep = true
        await t.host.usageLimitContinue.tick()
        expect(wakes).toBe(wakesAfterFirstPass)
        expect(await settledOrOpen(end)).toBe('open')
      } else if (reason === 'overdue while paused') {
        paused = true
        await t.host.usageLimitContinue.tick()
        expect(wakes).toBe(wakesAfterFirstPass)
        expect(await settledOrOpen(end)).toBe('open')
      }
      t.clock(NOW + HOUR + 24 * HOUR + 60_000)
      await t.host.usageLimitContinue.tick()
    } else if (reason === 'five refusals') {
      vi.spyOn(t.host, 'send').mockResolvedValue({
        ok: false,
        refusal: { code: 'agent_session_conflict', message: 'no' }
      })
      for (let i = 1; i <= 5; i++) {
        t.clock(NOW + HOUR + i * 20 * 60_000)
        await t.host.usageLimitContinue.tick()
      }
    } else {
      vi.spyOn(t.host, 'send').mockRejectedValue(new Error('lost'))
      t.clock(NOW + HOUR + 60_000)
      await t.host.usageLimitContinue.tick()
    }
    expect(wakes).toBe(wakesAfterFirstPass + 1)
    expect(await end).toMatchObject({
      outcome: 'failure',
      followedLimit: 'wait'
    })
    if (reason.startsWith('overdue')) {
      expect(t.rig.dispatch).toHaveBeenCalledTimes(1)
    }
    stopWake()
  } finally {
    await t.rig.dispose()
  }
})

it('rejoins a wait after restart, sends one continue, and returns its answer', async () => {
  const t = await setup(0)
  try {
    const beforeChecks = trackDispositionChecks(t.host)
    const first = t.bot()
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    expect(await beforeChecks.awaitOpen(first)).toBe('open')

    await t.rig.crashRestartHostFromDisk()
    const { host } = t.rig
    const afterChecks = trackDispositionChecks(host)
    host.deps.launchAccountHome = async () => ({
      variable: 'CLAUDE_CONFIG_DIR' as const,
      path: '/A'
    })
    await host.tabs.setSessionTabVisibility(SESSION, true)
    const afterRestart = watchBotTurnEnds(host, {
      waitForBackgroundWork: true,
      followsLimit: host
    }).next({ ...t.send })
    await host.usageLimitContinue.tick()
    expect(await afterChecks.awaitOpen(afterRestart)).toBe('open')

    t.clock(NOW + HOUR + 60_000)
    const before = t.rig.dispatch.mock.calls.length
    await eventually(async () => {
      await host.usageLimitContinue.tick()
      if (host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        t.rig.proveOpen()
      }
      expect(t.rig.dispatch.mock.calls.length).toBe(before + 1)
    })
    const msg = t.rig.dispatch.mock.calls.at(-1)![0].clientMessageId
    const { journal } = await host.conversation(SESSION)
    const fence = t.rig.store.getRecord(SESSION)!.lease.runtimeFence
    await t.rig.settleAccepted(msg, 'b')
    const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: 'b' })
    await appendRunningTurn(journal, {
      fence,
      name: 'b',
      at: NOW + HOUR + 60_500,
      userItemId: agentJournalSubmissionKey(msg)
    })
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'b-r' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'answer b' }] },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'b' },
      {
        kind: 'turn',
        turnId: 'b',
        providerTurnId: 'b',
        state: 'completed',
        outcome: 'success',
        startedAt: NOW + HOUR + 60_500,
        completedAt: NOW + HOUR + 61_000,
        userItemId: agentJournalSubmissionKey(msg)
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
    expect(await afterRestart).toMatchObject({
      outcome: 'success',
      message: 'answer b',
      followedLimit: 'wait'
    })
    expect(t.rig.dispatch.mock.calls.length - before).toBe(1)
  } finally {
    await t.rig.dispose()
  }
})

async function clearChat(t: Awaited<ReturnType<typeof setup>>) {
  const fields = agentSessionConversationCommandFields('clear')
  const cleared = await t.rig.host.conversationCommand(QUEUED_RIG_CALLER, {
    envelope: {
      ...t.rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId()),
      expectedRuntimeFence: t.fence()
    },
    command: 'clear'
  })
  expect(cleared).toMatchObject({ ok: true })
}

/** Watches a plain scheduled chat's run as the app does, launched or found again after a restart. */
function observePlainRun(t: Awaited<ReturnType<typeof setup>>, run: AutomationRun) {
  setStructuredAgentSessionHost(t.rig.host)
  const parts = {
    chatHost: { ensureStructuredAgentSessionHost: async () => {} },
    host: { openAgentSessionRecordStore: async () => t.rig.store },
    bots: { records: { list: () => [] } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds every part the observer reads
  const runtime = { parts } as unknown as OrcaRuntimeService
  const { signal } = new AbortController()
  return observeAutomationChatRun(runtime, run, signal, false, { automation: makeAutomation() })
}

async function restartApp(t: Awaited<ReturnType<typeof setup>>) {
  await t.rig.crashRestartHostFromDisk()
  await t.rig.host.reconcileRestartLeases()
  await t.rig.host.tabs.setSessionTabVisibility(SESSION, true)
}

const watchRun = (
  t: Awaited<ReturnType<typeof setup>>,
  kind: 'bot run' | 'plain chat',
  run: AutomationRun
): Promise<unknown> =>
  kind === 'plain chat'
    ? observePlainRun(t, run)
    : watchBotTurnEnds(t.rig.host, {
        waitForBackgroundWork: true,
        followsLimit: t.rig.host
      }).next({ ...t.send })

it.each(
  (['bot run', 'plain chat'] as const).flatMap((kind) =>
    (['nothing', 'a restart before it', 'a restart after it', 'a message after it'] as const).map(
      (also) => [kind, also] as const
    )
  )
)('ends the wait of a %s for good when its chat is cleared (with %s)', async (kind, also) => {
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0, undefined, kind === 'plain chat' ? { asPlainRun: run } : {})
  const restart = () => restartApp(t)
  const watch = () => watchRun(t, kind, run)
  const failed = kind === 'plain chat' ? { status: 'dispatch_failed' } : { outcome: 'failure' }
  const endsFailed = (end: Promise<unknown>) =>
    eventually(async () => expect(await settledOrOpen(end)).toMatchObject(failed))
  try {
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    if (also === 'a restart before it') {
      await restart()
    }
    const checks = trackDispositionChecks(t.rig.host)
    const end = watch()
    expect(await checks.awaitOpen(end)).toBe('open')
    await clearChat(t)
    if (also === 'a message after it') {
      await t.rig.workingSend({ fence: t.fence() })
    }
    if (also === 'a restart after it') {
      await restart()
      await endsFailed(watch())
    } else {
      await endsFailed(end)
    }
    const sent = t.rig.dispatch.mock.calls.length
    t.clock(NOW + HOUR + 60_000)
    await t.rig.host.usageLimitContinue.tick()
    await t.rig.host.usageLimitContinue.tick()
    const { journal } = await t.rig.host.conversation(SESSION)
    const pending = await journal.reads.pendingSubmissions()
    expect(pending.filter(({ origin }) => origin === 'host')).toEqual([])
    expect(t.rig.dispatch).toHaveBeenCalledTimes(sent)
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it.each(
  (['bot run', 'plain chat'] as const).flatMap((kind) =>
    (['nothing', 'a restart before it', 'a restart after it'] as const).map(
      (also) => [kind, also] as const
    )
  )
)('ends the wait of a %s when its prompt is rewound (with %s)', async (kind, also) => {
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const t = await setup(0, undefined, { asPlainRun: run, rewinds: true })
  try {
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    if (also === 'a restart before it') {
      await restartApp(t)
    }
    const checks = trackDispositionChecks(t.rig.host)
    let end = watchRun(t, kind, run)
    expect(await checks.awaitOpen(end)).toBe('open')
    const { journal } = await t.rig.host.conversation(SESSION)
    const fields = {
      itemId: agentJournalSubmissionKey(t.id),
      expectedEpoch: journal.cursor().epoch
    }
    const envelope = {
      ...t.rig.envelope(fields, 'agentSession.rewind', hostTestOperationId()),
      expectedRuntimeFence: t.fence()
    }
    expect(
      await t.rig.host.mutations.rewind(QUEUED_RIG_CALLER, { envelope, ...fields })
    ).toMatchObject({ ok: true })
    if (also === 'a restart after it') {
      await restartApp(t)
      end = watchRun(t, kind, run)
    }
    await eventually(async () =>
      expect(await settledOrOpen(end)).toMatchObject(
        kind === 'plain chat' ? { status: 'dispatch_failed' } : { unavailable: 'unattributed' }
      )
    )
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})

it.each(['bot run', 'plain chat'] as const)(
  'keeps a %s open while its accepted prompt has no turn yet, also after a restart',
  async (kind) => {
    const run = makeAutomationRun({ chatSessionId: SESSION })
    const t = await setup(0, undefined, { asPlainRun: run })
    try {
      await t.rig.settleAccepted(t.id, 'a')
      const staysOpen = async () => {
        const removed = vi.spyOn(
          (await t.rig.host.conversation(SESSION)).journal.reads,
          'presentationRemoved'
        )
        const end = watchRun(t, kind, run)
        await eventually(() => expect(removed).toHaveBeenCalled())
        expect(await removed.mock.results[0]!.value).toBe(false)
        expect(await settledOrOpen(end)).toBe('open')
      }
      await staysOpen()
      await restartApp(t)
      await staysOpen()
    } finally {
      setStructuredAgentSessionHost(null)
      await t.rig.dispose()
    }
  }
)

it.each(['bot run', 'plain chat'] as const)(
  'completes a %s whose removed-prompt lookup failed once before its turn came',
  async (kind) => {
    const run = makeAutomationRun({ chatSessionId: SESSION })
    const t = await setup(0, undefined, { asPlainRun: run })
    try {
      await t.rig.settleAccepted(t.id, 'a')
      const { reads } = (await t.host.conversation(SESSION)).journal
      const lookup = vi.spyOn(reads, 'presentationRemoved').mockRejectedValueOnce(new Error('busy'))
      const end = watchRun(t, kind, run)
      await eventually(() => expect(lookup).toHaveBeenCalled())
      expect(await settledOrOpen(end)).toBe('open')
      await t.turn(t.id, 'a', 'ok', NOW + 500)
      expect(await end).toMatchObject(
        kind === 'plain chat'
          ? { status: 'completed' }
          : { outcome: 'success', message: 'answer a' }
      )
    } finally {
      setStructuredAgentSessionHost(null)
      await t.rig.dispose()
    }
  }
)

it('still continues a limit that a chat hits after it was cleared', async () => {
  const t = await setup(0)
  try {
    await t.turn(t.id, 'a', 'ok', NOW + 500)
    await clearChat(t)
    const next = await t.rig.workingSend({ fence: t.fence() })
    await t.turn(next, 'b', 'limit', NOW + 2000)
    t.clock(NOW + HOUR + 60_000)
    await t.continued(3)
  } finally {
    await t.rig.dispose()
  }
})

it('sends no owner notice when the wait begins and pushes to phone if the waited run later fails', async () => {
  const t = await setup(0)
  try {
    const checks = trackDispositionChecks(t.host)
    const bot = makeTestBot({ id: 'bot-1', name: 'Ada', chatSessionId: 'home-1' })
    const automation = makeAutomation({
      id: 'auto-1',
      name: 'Morning check',
      dtstart: NOW,
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'none' }
    })
    const run = makeAutomationRun({
      id: 'run-1',
      trigger: 'scheduled',
      createdAt: NOW,
      scheduledFor: NOW
    })
    const notices: OwnerNotice[] = []
    const turns = watchBotTurnEnds(t.host, { waitForBackgroundWork: true, followsLimit: t.host })
    const watched = watchAndDeliverBotRun({
      turns,
      send: { ...t.send },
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
              notify: (notice) => notices.push(notice)
            },
            result
          )
      },
      sessions: { release: async () => {} },
      automation,
      run,
      bot,
      runsIn: 'new',
      resultsTo: 'none',
      ownsConversation: false
    })
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    expect(await checks.awaitOpen(watched)).toBe('open')
    expect(notices).toEqual([])

    // Giving up later fails the run once and re-enables phone push on the failure notice.
    t.clock(NOW + HOUR + 24 * HOUR + 60_000)
    await t.host.usageLimitContinue.tick()
    expect((await watched).status).toBe('dispatch_failed')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      title: "Ada couldn't finish",
      body: '"Morning check" ended before it finished.'
    })
    expect(notices[0]!.phone).toBeUndefined()
  } finally {
    await t.rig.dispose()
  }
})
