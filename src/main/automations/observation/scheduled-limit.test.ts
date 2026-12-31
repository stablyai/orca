import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { expect, it, vi } from 'vitest'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { deliverBotRunResult } from '../../bots/runs/bot-run-results'
import { botTurnStartFailureFlags } from '../../bots/turns/bot-turn-failure-fields'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { foldAutomationEvent } from '../../persistence/scheduling-automations/automation-run-occurrence-folding'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import { runForEvent, type AutomationTriggerRunContext } from '../automation-trigger-runs'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { earlierRunWaitsInChat } from '../dispatch/earlier-run-waits'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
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
  }
}

function makeAutomationRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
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
  }
}

async function setup(
  hops: number,
  onSwitch?: () => void,
  options?: { enabled?: boolean; asleep?: () => boolean; pick?: () => number }
) {
  let n = 0
  let clock = NOW + 1000
  const homes = ['/A', '/B', '/C']
  const picked = () => options?.pick?.() ?? -1
  const home = () => ({
    variable: 'CLAUDE_CONFIG_DIR' as const,
    path: homes[picked() >= 0 ? picked() : n]
  })
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: home() },
    acquiredAccountHome: home,
    accountKey: () => home().path,
    now: () => clock,
    usageLimitAutoContinue: {
      accountWitness: () => home().path,
      isAccountSwitchingEnabled: () => picked() < 0,
      launchAccountId: () => home().path,
      accountUsage: async (_provider, accountHome) =>
        picked() === 2 && 'path' in accountHome && accountHome.path === '/C'
          ? {
              scope: '/C',
              account: {
                key: '/C',
                refresh: () => false,
                read: () => ({
                  provider: 'claude' as const,
                  status: 'ok' as const,
                  updatedAt: clock,
                  session: {
                    usedPercent: 100,
                    resetsAt: NOW + 7_200_000,
                    windowMinutes: 300,
                    resetDescription: null
                  },
                  weekly: null,
                  error: null
                })
              }
            }
          : undefined,
      isAutomaticAccountSwitchingOn: () => picked() < 0 && hops > 0,
      isEnabled: () => options?.enabled ?? true,
      isWorkspaceAsleep: () => options?.asleep?.() ?? false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            onwardAccount: () => (picked() < 0 && n === 1 ? homes[n] : undefined),
            stateKey: () => `v${n}`,
            hasOtherAccount: () => n < hops,
            switch: async ({ cuts }) => {
              if (n >= hops) {
                return undefined
              }
              n++
              onSwitch?.()
              return { ...cuts[0], movedTo: homes[n], handled: cuts }
            }
          }
        ]
      ])
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  host.deps.launchAccountHome = async () => home()
  await host.tabs.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  const id = await rig.workingSend()
  const send = {
    sessionId: SESSION,
    clientMessageId: id,
    fingerprint: (await journal.reads.submission(id))!.payloadFingerprint
  }
  const turn = async (msg: string, name: string, kind: 'limit' | 'ok' | 'out', at: number) => {
    await rig.settleAccepted(msg, name)
    await appendRunningTurn(journal, {
      fence: fence(),
      name,
      at,
      userItemId: agentJournalSubmissionKey(msg)
    })
    if (kind === 'limit') {
      await appendUsageLimitedTurn(journal, {
        fence: fence(),
        name,
        at,
        userItemId: agentJournalSubmissionKey(msg),
        resetsAt: NOW + 3_600_000
      })
    } else if (kind === 'out') {
      await appendFailedTurn(
        journal,
        { fence: fence(), name, at, userItemId: agentJournalSubmissionKey(msg) },
        agentSessionFailureFact('notSignedIn', {})
      )
    } else {
      const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: name })
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${name}-r` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `answer ${name}` }] },
        { fence: fence(), turnScope: { kind: 'turn', turnItemId } }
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
          userItemId: agentJournalSubmissionKey(msg)
        },
        { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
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
  return {
    rig,
    host,
    id,
    turn,
    continued,
    send,
    bot: () =>
      watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host }).next({ ...send }),
    cut: () => journal.reads.usageLimitCut(),
    clock: (t: number) => {
      clock = t
    }
  }
}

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

const HOUR = 3_600_000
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

it('starts a new run for an event during a limit wait instead of folding into the waiting run', async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const t = await setup(0)
  try {
    setStructuredAgentSessionHost(t.host)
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
    // While actively working (not waiting at a limit), the event still folds.
    const folded = await runForEvent(ctx, 'auto-ev', ev('ev-2'))
    expect(folded?.id).toBe('run-ev-1')
    expect(dispatched).toEqual([])

    // Once waiting at a usage limit, a new event gets its own run.
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.host.usageLimitContinue.tick()
    const fresh = await runForEvent(ctx, 'auto-ev', ev('ev-3'))
    expect(fresh?.id).toBe('run-2')
    expect(dispatched).toEqual(['run-2'])

    // Even with many waiting runs on the same subject, admitting the next event reads only one chat.
    state.automationRuns[1] = {
      ...state.automationRuns[1]!,
      status: 'dispatched',
      chatSessionId: SESSION
    }
    const readsSpy = vi.spyOn(t.host, 'journalReads')
    const third = await runForEvent(ctx, 'auto-ev', ev('ev-4'))
    expect(third?.id).toBe('run-3')
    expect(readsSpy).toHaveBeenCalledTimes(1)
    readsSpy.mockRestore()
  } finally {
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
    vi.useRealTimers()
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
