import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { afterEach, expect, it, vi } from 'vitest'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { observeAutomationChatRun } from './runtime-chat-run-observer'
import { botTurnStartFailureFlags } from '../../bots/turns/bot-turn-failure-fields'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendFailedTurn,
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies
} from '../../bots/runs/bot-run-results'
import { AgentSessionPreDispatchError } from '../../native-chat/agent-session-wire/operations/structured-agent-session-operation-settlement'
import type { UsageLimitFallbackEntry } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import { makeDeliveryDeps } from '../../bots/runs/bot-run-background-work.test-fixture'
import { runWaitsAtLimit } from '../dispatch/earlier-run-waits'
import {
  clearChat,
  HOUR,
  makeAutomation,
  makeAutomationRun,
  sendRunPrompt,
  slotSkipped
} from './limited-chat-run.test-fixture'

let activeRig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await activeRig?.dispose()
  activeRig = undefined
})

const fullUsage = (updatedAt: number) => ({
  scope: '/C',
  account: {
    key: '/C',
    refresh: () => false,
    read: () => ({
      provider: 'claude' as const,
      status: 'ok' as const,
      updatedAt,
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
})

async function setup(
  hops: number,
  onSwitch?: () => void,
  options?: {
    enabled?: boolean
    asleep?: () => boolean
    pick?: () => number
    asRun?: AutomationRun
    asPlainRun?: AutomationRun
    rewinds?: true
    /** Read on each pass, so a test can change the bot's fallback agents midway. */
    fallbacks?: UsageLimitFallbackEntry[]
  }
) {
  let postponed = false
  let n = 0
  let clock = NOW + 1000
  const homes = ['/A', '/B', '/C']
  const picked = () => options?.pick?.() ?? -1
  const home = () => ({
    variable: options?.rewinds ? ('CODEX_HOME' as const) : ('CLAUDE_CONFIG_DIR' as const),
    path: homes[picked() >= 0 ? picked() : n]
  })
  const rig = await createQueuedMessageTestRig({
    ...(options?.rewinds
      ? { rewind: async () => ({ ok: true as const }) }
      : { agent: 'claude' as const }),
    restartable: true,
    attach: { accountHome: home() },
    acquiredAccountHome: home,
    accountKey: () => home().path,
    now: () => clock,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: {
      usageLimitProviderFallback: {
        candidates: () => [...(options?.fallbacks ?? [])],
        begin: () => {
          if (postponed) {
            throw new AgentSessionPreDispatchError('postponed')
          }
        },
        abort: () => {}
      }
    },
    usageLimitAutoContinue: {
      accountWitness: () => home().path,
      isAccountSwitchingEnabled: () => picked() < 0,
      launchAccountId: () => home().path,
      accountUsage: async (_p, a) =>
        picked() === 2 && 'path' in a && a.path === '/C' ? fullUsage(clock) : undefined,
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
  activeRig = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  host.deps.launchAccountHome = async () => home()
  await host.tabs.setSessionTabVisibility(SESSION, true)
  let { journal } = await host.conversation(SESSION)
  const fence = () => rig.store.getRecord(SESSION)!.lease.runtimeFence
  const id = options?.asRun
    ? await sendRunPrompt(rig, options.asRun)
    : options?.asPlainRun
      ? await sendRunPrompt(rig, options.asPlainRun, 'reuse-send')
      : await rig.workingSend()
  const send = {
    sessionId: SESSION,
    clientMessageId: id,
    fingerprint: (await journal.reads.submission(id))!.payloadFingerprint
  }
  const turn = async (
    msg: string,
    name: string,
    kind: 'running' | 'limit' | 'ok' | 'failed' | 'out',
    at: number,
    resetsAt: number | null = at < NOW + HOUR ? NOW + HOUR : at + HOUR
  ) => {
    journal = (await rig.host.conversation(SESSION)).journal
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
        resetsAt
      })
    } else if (kind === 'out') {
      await appendFailedTurn(
        journal,
        { fence: fence(), name, at, userItemId: agentJournalSubmissionKey(msg) },
        agentSessionFailureFact('notSignedIn', {})
      )
    } else if (kind !== 'running') {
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
          outcome: kind === 'ok' ? 'success' : 'failure',
          startedAt: at,
          completedAt: at,
          userItemId: agentJournalSubmissionKey(msg)
        },
        { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    rig.host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await rig.host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  const continued = async (count: number) => {
    await eventually(async () => {
      await rig.host.usageLimitContinue.tick()
      if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect(rig.dispatch.mock.calls.length).toBe(count)
    })
    return rig.dispatch.mock.calls.at(-1)![0].clientMessageId
  }
  /** The background work of `after` wakes a turn that the usage limit cuts. */
  const cutFollowUp = async (after: string, name: string, at: number) => {
    await appendUsageLimitedTurn(journal, {
      fence: fence(),
      name,
      at,
      originTurnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: after }),
      resetsAt: NOW + 3_600_000
    })
    host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }
  return {
    rig,
    host,
    store,
    id,
    home,
    turn,
    cutFollowUp,
    continued,
    account: () => homes[n],
    /** A postponed move is retried a minute later. */
    postponeMoves: (on: boolean) => {
      postponed = on
    },
    send,
    fence,
    bot: (fallbackWait?: { waitMs?: number; recheckMs?: number }) =>
      watchBotTurnEnds(rig.host, {
        waitForBackgroundWork: true,
        followsLimit: rig.host,
        fallbackWait: { recheckMs: 20, ...fallbackWait }
      }).next({ ...send }),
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
it.each([
  { joined: false, status: 'completed', posts: ['answer b'] },
  { joined: true, status: 'dispatch_failed', posts: [] }
])(
  'ends a run whose follow-up turn the limit cuts as $status (another message joined: $joined)',
  async ({ joined, status, posts }) => {
    const t = await setup(1)
    const { posted, deliver } = makeDeliveryDeps()
    try {
      await t.turn(t.id, 'a', 'ok', NOW + 400)
      if (joined) {
        await t.rig.host.mutations.settleLateDispatch({
          sessionId: SESSION,
          clientMessageId: await t.rig.workingSend(),
          providerIdentity: { provider: 'orca', clientMessageId: 'joined' },
          answeredInTurn: { turn: { provider: 'orca', clientMessageId: 'wake' }, via: 'steer' }
        })
      }
      await t.cutFollowUp('a', 'wake', NOW + 500)
      const run = t.bot().then(deliver)
      const next = await t.continued(joined ? 3 : 2)
      await t.turn(next, 'b', 'ok', NOW + 2000)
      expect(await run).toMatchObject({ status })
      expect(posted).toEqual(posts)
    } finally {
      await t.rig.dispose()
    }
  }
)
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
it('leaves the reply out of the note when a run another message joined fails after a switch', async () => {
  const t = await setup(1)
  const notes: unknown[] = []
  try {
    const end = t.bot()
    await t.turn(t.id, 'a', 'running', NOW + 400)
    const joined = t.rig.send('another question')
    await joined.result
    expect(await t.rig.sendNow(joined.id)).toMatchObject({ ok: true })
    await eventually(() => expect(t.rig.dispatch.mock.calls.length).toBe(2))
    await t.host.mutations.settleLateDispatch({
      sessionId: SESSION,
      clientMessageId: t.rig.dispatch.mock.calls[1]![0].clientMessageId,
      providerIdentity: { provider: 'orca', clientMessageId: 'joined' },
      answeredInTurn: { turn: { provider: 'orca', clientMessageId: 'a' }, via: 'steer' }
    })
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    await t.turn(await t.continued(3), 'b', 'failed', NOW + 2000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed run only leaves a note and an alert
    const deps = {
      homeOf: () => 'owner',
      noteToChat: async (_bot: unknown, _home: unknown, note: unknown) => void notes.push(note),
      notify: () => {}
    } as unknown as BotRunDeliveryDependencies
    const run = await deliverBotRunResult(deps, {
      automation: { id: 'auto-1', name: 'Weekly check', dtstart: NOW },
      run: { id: 'run-1', trigger: 'scheduled', createdAt: NOW },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed run reads only these fields
      bot: { id: 'bot-1', name: 'Helper', agent: 'claude', notifications: {} } as never,
      target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false },
      sessionId: SESSION,
      ended: await end
    })
    expect(run.status).toBe('dispatch_failed')
    expect(notes).toMatchObject([{ outcome: 'couldNotFinish' }])
    expect(JSON.stringify([run, notes])).not.toContain('answer b')
  } finally {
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

type Setup = Awaited<ReturnType<typeof setup>>
const settledOrOpen = async <T>(p: Promise<T>): Promise<T | 'open'> => {
  await new Promise((resolve) => setImmediate(resolve))
  return Promise.race([p, 'open' as const])
}

function trackDispositionChecks(host: Setup['host']) {
  const checked: string[] = []
  const orig = host.usageLimitContinue.disposition.bind(host.usageLimitContinue)
  vi.spyOn(host.usageLimitContinue, 'disposition').mockImplementation((...a) =>
    orig(...a).finally(() => checked.push(a[1]))
  )
  return async <T>(p: Promise<T>, min = 1, turn?: string) => {
    await eventually(() =>
      expect(
        turn ? checked.filter((id) => id === turn).length : checked.length
      ).toBeGreaterThanOrEqual(min)
    )
    return settledOrOpen(p)
  }
}

it.each([
  'overdue',
  'overdue after a switch',
  'fails after continuing',
  'overdue while asleep',
  'overdue while paused',
  'overdue while paused after its Continue could not start',
  'five refusals',
  'unconfirmed send',
  'signed-out account picked again'
] as const)('ends a waiting run once and promptly when the chat gives up (%s)', async (reason) => {
  let asleep = false
  let paused = false
  let pick = -1
  const signedOut = reason === 'signed-out account picked again'
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const switched = reason === 'overdue after a switch'
  const t = await setup(signedOut || switched ? 1 : 0, undefined, {
    asleep: () => asleep,
    pick: () => pick,
    ...(signedOut ? { asRun: run } : {})
  })
  t.host.deps.chatPaused = () => paused
  const tick = () => t.host.usageLimitContinue.tick()
  const checks = () =>
    Promise.all([slotSkipped([run]), slotSkipped([run], 'chat'), runWaitsAtLimit(run)])
  setStructuredAgentSessionHost(t.host)
  const awaitOpen = trackDispositionChecks(t.host)
  let wakes = 0
  const stopWake = t.host.usageLimitContinue.onDispositionChange(() => (wakes += 1))
  const end = t.bot()
  await t.turn(t.id, 'a', 'limit', NOW + 500, switched ? null : undefined)
  if (signedOut) {
    const next = await t.continued(2)
    pick = 2
    await t.turn(next, 'b', 'out', NOW + 2000)
    await tick()
    expect(await checks()).toEqual([true, true, true])
  }
  if (switched) {
    await t.turn(await t.continued(2), 'b', 'limit', NOW + 2000)
  }
  await tick()
  let wakesAfterFirstPass = wakes
  await tick()
  await tick()
  expect(wakes).toBe(wakesAfterFirstPass)
  const waitedTurn =
    switched || signedOut
      ? agentJournalItemKey({ provider: 'orca', clientMessageId: 'b' })
      : undefined
  expect(await awaitOpen(end, 1, waitedTurn)).toBe('open')
  if (reason.endsWith('could not start')) {
    const limits = t.host.usageLimitContinue
    await t.host.releaseIdleSession(SESSION)
    vi.spyOn(t.rig.adapter, 'open').mockRejectedValueOnce(new Error('could not start'))
    t.clock(NOW + HOUR + 60_000)
    await tick()
    // The refused send opens the same limit again.
    await eventually(async () =>
      expect(await (await t.host.journalReads(SESSION)).usageLimitSweepCut()).toMatchObject({
        retryUnsent: true
      })
    )
    const seen = vi.mocked(limits.disposition).mock.calls.length
    await eventually(() => {
      limits.switchSettled(SESSION)
      expect(vi.mocked(limits.disposition).mock.calls.length).toBeGreaterThan(seen + 2)
    })
    wakesAfterFirstPass = wakes
  }
  if (signedOut) {
    pick = 1
    await tick()
    expect(await checks()).toEqual([false, false, false])
  } else if (reason.startsWith('overdue')) {
    if (reason !== 'overdue' && !switched) {
      asleep = reason === 'overdue while asleep'
      paused = reason.startsWith('overdue while paused')
      await tick()
      expect(wakes).toBe(wakesAfterFirstPass)
      expect(await settledOrOpen(end)).toBe('open')
    }
    t.clock(NOW + 25 * HOUR + 60_000)
    await tick()
  } else if (reason === 'fails after continuing') {
    t.clock(NOW + HOUR + 60_000)
    await t.turn(await t.continued(2), 'b', 'failed', NOW + HOUR + 60_500)
  } else if (reason === 'five refusals') {
    vi.spyOn(t.host, 'send').mockResolvedValue({
      ok: false,
      refusal: { code: 'agent_session_conflict', message: 'no' }
    })
    for (let i = 1; i <= 5; i++) {
      t.clock(NOW + HOUR + i * 20 * 60_000)
      await tick()
    }
  } else {
    vi.spyOn(t.host, 'send').mockRejectedValue(new Error('lost'))
    t.clock(NOW + HOUR + 60_000)
    await tick()
  }
  if (reason !== 'fails after continuing') {
    expect(wakes).toBe(wakesAfterFirstPass + 1)
  }
  const ended = await end
  expect(ended).toMatchObject({ outcome: 'failure', followedLimit: 'wait' })
  const phone: (false | undefined)[] = []
  await makeDeliveryDeps((notice) => phone.push(notice.phone)).deliver(ended)
  expect(phone).toEqual([reason === 'fails after continuing' ? false : undefined])
  if (reason.startsWith('overdue')) {
    expect(t.rig.dispatch).toHaveBeenCalledTimes(switched ? 2 : 1)
  }
  stopWake()
})

async function restartApp(t: Setup, reconcile = true) {
  await t.rig.crashRestartHostFromDisk()
  t.rig.host.deps.launchAccountHome = async () => t.home()
  if (reconcile) {
    await t.rig.host.reconcileRestartLeases()
  }
  await t.rig.host.tabs.setSessionTabVisibility(SESSION, true)
}

it('rejoins a wait after restart, sends one continue, and returns its answer', async () => {
  const t = await setup(0)
  const first = t.bot()
  const beforeOpen = trackDispositionChecks(t.host)
  await t.turn(t.id, 'a', 'limit', NOW + 500)
  await t.host.usageLimitContinue.tick()
  expect(await beforeOpen(first)).toBe('open')
  await restartApp(t, false)
  const afterOpen = trackDispositionChecks(t.rig.host)
  const afterRestart = t.bot()
  await t.rig.host.usageLimitContinue.tick()
  expect(await afterOpen(afterRestart)).toBe('open')
  t.clock(NOW + HOUR + 60_000)
  const before = t.rig.dispatch.mock.calls.length
  await t.turn(await t.continued(before + 1), 'b', 'ok', NOW + HOUR + 60_500)
  expect(await afterRestart).toMatchObject({
    outcome: 'success',
    message: 'answer b',
    followedLimit: 'wait'
  })
  expect(t.rig.dispatch.mock.calls.length - before).toBe(1)
})

function watchRun(t: Setup, kind: 'bot run' | 'plain chat', run: AutomationRun): Promise<unknown> {
  if (kind === 'bot run') {
    return t.bot()
  }
  setStructuredAgentSessionHost(t.rig.host)
  const parts = {
    chatHost: { ensureStructuredAgentSessionHost: async () => {} },
    host: { openAgentSessionRecordStore: async () => t.rig.store },
    bots: { records: { list: () => [] } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holds every part the observer reads
  const rt = { parts } as unknown as OrcaRuntimeService
  return observeAutomationChatRun(rt, run, new AbortController().signal, false, {
    automation: makeAutomation()
  })
}

const whens = ['nothing', 'a restart before it', 'a restart after it'] as const
const clearOrRewind = (['bot run', 'plain chat'] as const).flatMap((k) => [
  ...[...whens, 'a message after it' as const].map((a) => [k, 'cleared', a] as const),
  ...whens.map((a) => [k, 'rewound', a] as const)
])

it.each(clearOrRewind)('ends a waiting %s when %s (with %s)', async (kind, action, also) => {
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const rewinds = action === 'rewound' ? { rewinds: true as const } : {}
  const opts = action === 'rewound' || kind === 'plain chat' ? { asPlainRun: run, ...rewinds } : {}
  const t = await setup(0, undefined, opts)
  await t.turn(t.id, 'a', 'limit', NOW + 500)
  await t.host.usageLimitContinue.tick()
  if (also === 'a restart before it') {
    await restartApp(t)
  }
  const awaitOpen = trackDispositionChecks(t.rig.host)
  let end = watchRun(t, kind, run)
  expect(await awaitOpen(end)).toBe('open')
  if (action === 'cleared') {
    await clearChat(t)
    if (also === 'a message after it') {
      await t.rig.workingSend({ fence: t.fence() })
    }
  } else {
    const expectedEpoch = (await t.rig.host.conversation(SESSION)).journal.cursor().epoch
    const fields = { itemId: agentJournalSubmissionKey(t.id), expectedEpoch }
    const env = t.rig.envelope(fields, 'agentSession.rewind', hostTestOperationId())
    const envelope = { ...env, expectedRuntimeFence: t.fence() }
    expect(
      await t.rig.host.mutations.rewind(QUEUED_RIG_CALLER, { envelope, ...fields })
    ).toMatchObject({ ok: true })
  }
  if (also === 'a restart after it') {
    await restartApp(t)
    end = watchRun(t, kind, run)
  }
  const failed =
    kind === 'plain chat'
      ? { status: 'dispatch_failed' }
      : action === 'rewound'
        ? { unavailable: 'unattributed' }
        : { outcome: 'failure' }
  await eventually(async () => expect(await settledOrOpen(end)).toMatchObject(failed))
  if (action === 'cleared') {
    const sent = t.rig.dispatch.mock.calls.length
    t.clock(NOW + HOUR + 60_000)
    await t.rig.host.usageLimitContinue.tick()
    await t.rig.host.usageLimitContinue.tick()
    const { reads } = (await t.rig.host.conversation(SESSION)).journal
    expect((await reads.pendingSubmissions()).filter((s) => s.origin === 'host')).toEqual([])
    expect(t.rig.dispatch).toHaveBeenCalledTimes(sent)
    if (kind === 'bot run' && also === 'nothing') {
      await t.turn(await t.rig.workingSend({ fence: t.fence() }), 'b', 'limit', NOW + HOUR + 65_000)
      t.clock(NOW + 2 * HOUR + 120_000)
      await t.continued(sent + 2)
    }
  }
})

it.each(['bot run', 'plain chat'] as const)(
  'keeps a %s open without a turn yet (including after restart or one failed lookup) and completes it',
  async (kind) => {
    const run = makeAutomationRun({ chatSessionId: SESSION })
    const t = await setup(0, undefined, { asPlainRun: run })
    await t.rig.settleAccepted(t.id, 'a')
    const reads = () => t.rig.host.conversation(SESSION).then((c) => c.journal.reads)
    const removed = vi.spyOn(await reads(), 'presentationRemoved')
    const first = watchRun(t, kind, run)
    await eventually(() => expect(removed).toHaveBeenCalled())
    expect(await removed.mock.results[0]!.value).toBe(false)
    expect(await settledOrOpen(first)).toBe('open')
    await restartApp(t)
    const lookup = vi
      .spyOn(await reads(), 'presentationRemoved')
      .mockRejectedValueOnce(new Error('busy'))
    const end = watchRun(t, kind, run)
    await eventually(() => expect(lookup).toHaveBeenCalled())
    expect(await settledOrOpen(end)).toBe('open')
    await t.turn(t.id, 'a', 'ok', NOW + 500)
    const ok =
      kind === 'plain chat' ? { status: 'completed' } : { outcome: 'success', message: 'answer a' }
    expect(await end).toMatchObject(ok)
  }
)

const SONNET: UsageLimitFallbackEntry = { agent: 'claude', model: 'sonnet' }

it('follows a fallback move before another account', async () => {
  const t = await setup(1, undefined, { fallbacks: [SONNET] })
  const end = t.bot()
  await t.turn(t.id, 'a', 'limit', NOW + 500)
  const move = await t.continued(2)
  expect(t.account()).toBe('/A')
  await t.turn(move, 'b', 'ok', NOW + 2000)
  const result = await end
  expect(result).toMatchObject({ outcome: 'success', message: 'answer b' })
  expect(result.followedLimit).toBeUndefined()
})

it('waits for the fallback move of a background wake turn that hit its limit', async () => {
  const t = await setup(0, undefined, { fallbacks: [SONNET], enabled: false })
  const moveOf = vi.spyOn(t.rig.host.usageLimitContinue.fallback, 'moveOf')
  // No account switch is pending, so only the move keeps the run open.
  vi.spyOn(t.rig.host.usageLimitContinue, 'awaitLimitSwitch').mockResolvedValue(null)
  t.postponeMoves(true)
  await t.turn(t.id, 'a', 'ok', NOW + 500)
  await t.cutFollowUp('a', 'wake', NOW + 600)
  const end = t.bot()
  // It asks again for the move, so it did not end on the limit.
  await vi.waitFor(() => expect(moveOf.mock.calls.length).toBeGreaterThan(1))
  expect(await settledOrOpen(end)).toBe('open')
  t.postponeMoves(false)
  t.clock(NOW + 120_000)
  await t.turn(await t.continued(2), 'b', 'ok', NOW + 121_000)
  expect(await end).toMatchObject({ outcome: 'success', message: 'answer b' })
})

it('keeps waiting for the reset after its wait for a fallback move is over', async () => {
  const t = await setup(0, undefined, { fallbacks: [SONNET], enabled: false })
  const limits = t.rig.host.usageLimitContinue
  vi.spyOn(limits, 'awaitLimitSwitch').mockResolvedValue('held')
  const disposition = vi.spyOn(limits, 'disposition').mockResolvedValue('pending')
  t.postponeMoves(true)
  await t.turn(t.id, 'a', 'limit', NOW + 500)
  const end = t.bot({ waitMs: 50 })
  await vi.waitFor(() => expect(disposition).toHaveBeenCalled())
  const asked = disposition.mock.calls.length
  limits.switchSettled(SESSION)
  await vi.waitFor(() => expect(disposition.mock.calls.length).toBeGreaterThan(asked))
  expect(await settledOrOpen(end)).toBe('open')
  t.postponeMoves(false)
  t.clock(NOW + 120_000)
  await t.turn(await t.continued(2), 'b', 'ok', NOW + 121_000)
  expect(await end).toMatchObject({ outcome: 'success', message: 'answer b' })
})

it('follows an account switch, then a fallback move, and never goes back to the switch', async () => {
  const options: { fallbacks?: UsageLimitFallbackEntry[]; enabled?: boolean } = {}
  const t = await setup(1, undefined, options)
  const end = t.bot()
  await t.turn(t.id, 'a', 'limit', NOW + 500)
  const switched = await t.continued(2)
  expect(t.account()).toBe('/B')
  options.fallbacks = [SONNET]
  t.clock(NOW + 3000)
  await t.turn(switched, 'b', 'limit', NOW + 2000)
  const moved = await t.continued(3)
  options.fallbacks = []
  // Nothing waits for the reset, so the run ends here.
  options.enabled = false
  t.clock(NOW + 5000)
  await t.turn(moved, 'c', 'limit', NOW + 4000)
  await t.rig.host.usageLimitContinue.tick()
  expect(await end).toMatchObject({
    outcome: 'failure',
    turnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'c' }),
    followedLimit: 'switch'
  })
})
