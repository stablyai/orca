import { expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { claudeProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { selectStructuredAgentSettledTurns } from '../../../../../shared/agent-session/view/structured-agent-session-turn-timing'
import type { AgentSessionTurnCompletionEvent } from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  hostTestAttachParams,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

async function setupQuietSwitchRig(agent: 'claude' | 'codex') {
  const home =
    agent === 'claude'
      ? { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/orca-quiet-claude' }
      : { variable: 'CODEX_HOME', path: '/tmp/orca-quiet-codex' }
  let currentHome = home
  let moveCount = 0
  let after = 0
  let asleep = false
  let idle = true
  let stateVersion = 'v0'
  let switchHandler: AutomaticSwitchAdapter['switch'] = async () => undefined
  const adapter: AutomaticSwitchAdapter = {
    provider: agent,
    label: agent === 'claude' ? 'Claude' : 'Codex',
    after: () => after,
    idle: () => idle,
    stateKey: () => stateVersion,
    hasOtherAccount: () => true,
    switch: async (request) => {
      const result = await switchHandler(request)
      if (result && !('reasons' in result)) {
        moveCount += 1
        currentHome = { ...home, path: `${home.path}-moved-${moveCount}` }
      }
      return result
    }
  }
  const rig = await createQueuedMessageTestRig({
    ...(agent === 'claude' ? { agent: 'claude' as const } : {}),
    restartable: true,
    attach: { accountHome: home },
    acquiredAccountHome: () => currentHome,
    now: () => NOW + 1000,
    usageLimitAutoContinue: {
      accountWitness: () => currentHome.path,
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => true,
      isWorkspaceAsleep: () => asleep,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        [agent, adapter]
      ])
    }
  })

  await eventually(() =>
    expect(rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  rig.host.deps.launchAccountHome = async () => currentHome
  await rig.host.setSessionTabVisibility(SESSION, true)
  const { journal } = await rig.host.conversation(SESSION)

  // Baseline the completion feed on an active turn before testing usage-limit edges.
  const completions: { turnId: string; outcome: string }[] = []
  rig.host.subscribeTurnCompletions({
    id: 'test-subscriber',
    includePrompts: true,
    emit: (event: AgentSessionTurnCompletionEvent) => {
      if (event.type === 'completion') {
        completions.push({
          turnId: event.completion.turnId,
          outcome: event.completion.outcome
        })
      }
    }
  })

  const fence = () => rig.store.getRecord(SESSION)!.lease.runtimeFence
  const settledDispatches = new Set<string>()
  const settleContinuations = async () => {
    await eventually(() => {
      if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect(
        rig.dispatch.mock.calls.some(([call]) => !settledDispatches.has(call.clientMessageId))
      ).toBe(true)
    })
    for (const [call] of rig.dispatch.mock.calls) {
      if (!settledDispatches.has(call.clientMessageId)) {
        settledDispatches.add(call.clientMessageId)
        await rig.settleAccepted(call.clientMessageId, call.clientMessageId)
      }
    }
  }
  const startTurn = async (name: string) => {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: name },
      { kind: 'turn', turnId: name, providerTurnId: name, state: 'running', startedAt: NOW },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig.host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await rig.host.collaboratorsForTests().clientDelivery.drainStatusWrites()
  }

  const failWithUsageLimit = async (name: string, at: number, reset = true) => {
    const turn = { provider: 'orca' as const, clientMessageId: name }
    const turnItemId = agentJournalItemKey(turn)
    // Status row lands before turn completion, matching real provider failure commits.
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `${name}-limit` },
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(
          agentSessionFailureFact('usageLimitReached', {
            usageLimit: reset ? { resetsAt: RESET } : {}
          }),
          { surface: 'row' }
        )
      },
      { fence: fence(), turnScope: { kind: 'turn', turnItemId } }
    )
    await journal.appendItem(
      turn,
      {
        kind: 'turn',
        turnId: name,
        providerTurnId: name,
        state: 'completed',
        outcome: 'failure',
        startedAt: at,
        completedAt: at
      },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    rig.host.collaboratorsForTests().clientDelivery.publishJournal(SESSION, journal)
    await rig.host.collaboratorsForTests().clientDelivery.drainStatusWrites()
    return turnItemId
  }

  return {
    rig,
    journal,
    completions,
    fence,
    startTurn,
    settleContinuations,
    failWithUsageLimit,
    selectOther: () => void (currentHome = { ...home, path: `${home.path}-other` }),
    setAfter: (v: number) => void (after = v),
    setAsleep: (v: boolean) => void (asleep = v),
    setIdle: (v: boolean) => void (idle = v),
    // No answer, as Antigravity's adapter gives.
    dropOtherAccount: () => {
      delete adapter.hasOtherAccount
    },
    bumpState: () => void (stateVersion += '+'),
    setSwitch: (fn: typeof switchHandler) => void (switchHandler = fn)
  }
}

for (const agent of ['claude', 'codex'] as const) {
  it(`stays silent on moved switch and announces on stays, switching off, or left candidates (${agent})`, async () => {
    const ctx = await setupQuietSwitchRig(agent)
    try {
      // 1. Successful switch ('moved'): silent on feed, 'moved' for awaitLimitSwitch, "Moved to" note written.
      let releaseMove!: () => void
      const moveGate = new Promise<void>((r) => (releaseMove = r))
      ctx.setSwitch(async ({ cuts }) => {
        await moveGate
        return { ...cuts[0], movedTo: 'next@example.test', handled: cuts }
      })
      await ctx.startTurn('turn-moved')
      const movedTurnId = await ctx.failWithUsageLimit('turn-moved', NOW + 10)
      const movedPromise = ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, movedTurnId)
      expect(ctx.completions).toEqual([])
      releaseMove()
      expect(await movedPromise).toBe('moved')
      await ctx.settleContinuations()
      await ctx.rig.host.usageLimitContinue.tick()
      // Continuation runs: still zero failure completions.
      await ctx.startTurn('turn-after-move')
      expect(ctx.completions).toEqual([])
      const movedNotes = (await readTestJournalSnapshot(ctx.journal)).items
        .map((item) => (item.body.kind === 'status' ? item.body.text : ''))
        .filter((text) => text.includes('Moved to next@example.test.'))
      expect(movedNotes).toHaveLength(1)

      // 2. Failed switch ('stays'): held until sweep settles, then announces the exact failure once.
      ctx.bumpState()
      await ctx.journal.appendItem(
        { provider: 'orca', clientMessageId: 'user-stays' },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'next prompt' }] },
        { fence: ctx.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      let releaseStays!: () => void
      const staysGate = new Promise<void>((resolve) => {
        releaseStays = resolve
      })
      ctx.setSwitch(async ({ cuts }) => {
        await staysGate
        return { reasons: [{ cut: cuts[0], reason: 'no-other-account' }] }
      })
      await ctx.startTurn('turn-stays')
      const staysTurnId = await ctx.failWithUsageLimit('turn-stays', NOW + 20)
      const staysPromise = ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, staysTurnId)
      expect(ctx.completions).toEqual([])
      releaseStays()
      expect(await staysPromise).toBe('stays')
      await eventually(() =>
        expect(ctx.completions).toEqual([{ turnId: 'turn-stays', outcome: 'failure' }])
      )

      // 3. Held cut deferred while adapter is busy, then leaves candidates (workspace sleeps): reconciled to 'stays'.
      ctx.completions.length = 0
      ctx.bumpState()
      ctx.setIdle(false)
      ctx.setSwitch(async () => {
        throw new Error('switch should not run while workspace is asleep')
      })
      await ctx.startTurn('turn-slept')
      const sleptTurnId = await ctx.failWithUsageLimit('turn-slept', NOW + 30)
      const sleptPromise = ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, sleptTurnId)
      await ctx.rig.host.usageLimitContinue.tick()
      expect(ctx.completions).toEqual([])
      // Workspace sleeps before the adapter becomes idle; next pass reconciles the hold to 'stays'.
      ctx.setAsleep(true)
      ctx.setIdle(true)
      await ctx.rig.host.usageLimitContinue.tick()
      expect(await sleptPromise).toBe('stays')
      await eventually(() =>
        expect(ctx.completions).toEqual([{ turnId: 'turn-slept', outcome: 'failure' }])
      )

      // 4. Switching off: announces immediately in the same observe, awaitLimitSwitch returns null.
      ctx.completions.length = 0
      ctx.setAsleep(false)
      ctx.setAfter(Number.POSITIVE_INFINITY)
      await ctx.startTurn('turn-off')
      const offTurnId = await ctx.failWithUsageLimit('turn-off', NOW + 40)
      expect(await ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, offTurnId)).toBeNull()
      expect(ctx.completions).toEqual([{ turnId: 'turn-off', outcome: 'failure' }])
    } finally {
      await ctx.rig.dispose()
    }
  })
}

it('does not prematurely release a cut held mid-tick before rerun can switch it', async () => {
  const ctx = await setupQuietSwitchRig('claude')
  try {
    let firstStarted!: () => void
    const firstEntered = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let calls = 0
    ctx.setSwitch(async ({ cuts }) => {
      calls += 1
      if (calls === 1) {
        firstStarted()
        await firstGate
        return { ...cuts[0], movedTo: 'acct-2@example.test', handled: cuts }
      }
      return { ...cuts[0], movedTo: 'acct-3@example.test', handled: cuts }
    })

    await ctx.startTurn('turn-first')
    await ctx.failWithUsageLimit('turn-first', NOW + 10)
    await firstEntered

    // While tick 1 is suspended in adapter.switch, a new chain-0 cut arrives and registers a hold.
    ctx.bumpState()
    await ctx.startTurn('turn-between')
    await ctx.startTurn('turn-mid-tick')
    const midTurnId = await ctx.failWithUsageLimit('turn-mid-tick', NOW + 20)
    const midCut = await ctx.rig.host
      .collaboratorsForTests()
      .clientDelivery.readUsageLimitCut(SESSION, true)
    expect(midCut).toMatchObject({ turnItemId: midTurnId, chain: 0 })
    const midPromise = ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, midTurnId)
    releaseFirst()

    expect(await midPromise).toBe('moved')
    expect(ctx.completions).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})

it('resolves an in-flight committed switch to moved even if switching turns off mid-pass', async () => {
  const ctx = await setupQuietSwitchRig('claude')
  try {
    let switchEntered!: () => void
    const entered = new Promise<void>((r) => (switchEntered = r))
    let releaseSwitch!: () => void
    const gate = new Promise<void>((r) => (releaseSwitch = r))
    ctx.setSwitch(async ({ cuts }) => {
      switchEntered()
      await gate
      return { ...cuts[0], movedTo: 'next@example.test', handled: cuts }
    })

    await ctx.startTurn('turn-commit-race')
    const turnId = await ctx.failWithUsageLimit('turn-commit-race', NOW + 10)
    await entered
    const verdictPromise = ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turnId)

    // Turn switching off while adapter.switch is in flight; the committed move still wins.
    ctx.setAfter(Number.POSITIVE_INFINITY)
    void ctx.rig.host.usageLimitContinue.tick()
    releaseSwitch()

    expect(await verdictPromise).toBe('moved')
    expect(ctx.completions).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})

it('keeps published status working while switching, folds Failed after into Moved to, and restores failure on stays', async () => {
  const userKey = (id: string) => agentJournalItemKey({ provider: 'orca', clientMessageId: id })
  const ctx = await setupQuietSwitchRig('claude')
  const addUser = (id: string) =>
    ctx.rig.journal().appendItem(
      { provider: 'orca', clientMessageId: id },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'check files' }] },
      {
        fence: ctx.rig.store.getRecord(SESSION)!.lease.runtimeFence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  try {
    let releaseSwitch!: () => void
    const gate = new Promise<void>((r) => (releaseSwitch = r))
    ctx.setSwitch(async ({ cuts }) => {
      await gate
      return { ...cuts[0], movedTo: 'next@example.test', handled: cuts }
    })
    await addUser('user-silent')
    await ctx.startTurn('turn-silent')
    const turnId = await ctx.failWithUsageLimit('turn-silent', NOW + 10)
    await eventually(() => {
      const s = ctx.rig.host.readStatusSummary(SESSION)
      expect(s?.status).toBe('working')
      expect(s?.turnOutcome ?? s?.usageLimitContinue).toBeUndefined()
      expect(s?.usageLimitSwitch).toEqual({ turnItemId: turnId })
    })
    const verdict = ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, turnId)
    releaseSwitch()
    expect(await verdict).toBe('moved')
    await ctx.settleContinuations()
    expect(ctx.rig.host.readStatusSummary(SESSION)?.usageLimitSwitch).toBeUndefined()
    await eventually(async () => {
      const { items } = await readTestJournalSnapshot(ctx.rig.journal())
      expect(selectStructuredAgentSettledTurns(items).get(userKey('user-silent'))).toBeNull()
    })
    ctx.bumpState()
    let releaseStays!: () => void
    const staysGate = new Promise<void>((r) => (releaseStays = r))
    ctx.setSwitch(async ({ cuts }) => {
      await staysGate
      return { reasons: [{ cut: cuts[0], reason: 'no-other-account' }] }
    })
    // Only a known other account is announced.
    ctx.dropOtherAccount()
    await addUser('user-stays')
    await ctx.startTurn('turn-stays')
    const staysTurnId = await ctx.failWithUsageLimit('turn-stays', NOW + 20)
    // Held as on main, with no switch to announce.
    await eventually(() => expect(ctx.rig.host.readStatusSummary(SESSION)?.status).toBe('working'))
    expect(ctx.rig.host.readStatusSummary(SESSION)?.usageLimitSwitch).toBeUndefined()
    releaseStays()
    expect(await ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, staysTurnId)).toBe(
      'stays'
    )
    await eventually(() =>
      expect(ctx.rig.host.readStatusSummary(SESSION)).toMatchObject({
        status: 'idle',
        turnOutcome: 'failure'
      })
    )
    const { items } = await readTestJournalSnapshot(ctx.rig.journal())
    expect(selectStructuredAgentSettledTurns(items).get(userKey('user-stays'))?.verdict).toBe(
      'failure'
    )
  } finally {
    await ctx.rig.dispose()
  }
})

it('releases a switched verdict to stays when new work or a provider switch supersedes the cut before continuation', async () => {
  const ctx = await setupQuietSwitchRig('claude')
  let switchCommits = 0
  const track = (promise: Promise<'moved' | 'stays' | null>) => {
    let result: 'moved' | 'stays' | null | 'pending' = 'pending'
    void promise.then((value) => {
      result = value
    })
    return () => result
  }
  try {
    // 1. New work arrives after the switch commits (and switching turns off) before continuation runs.
    let entered1!: () => void
    const switchEntered1 = new Promise<void>((r) => (entered1 = r))
    let release1!: () => void
    const gate1 = new Promise<void>((r) => (release1 = r))
    ctx.setSwitch(async ({ cuts }) => {
      entered1()
      await gate1
      await ctx.journal.appendItem(
        { provider: 'orca', clientMessageId: 'user-supersedes-sweep' },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'new work' }] },
        { fence: ctx.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      switchCommits += 1
      return { ...cuts[0], movedTo: 'acct-2@example.test', handled: cuts }
    })
    await ctx.startTurn('turn-superseded-sweep')
    const sweepTurnId = await ctx.failWithUsageLimit('turn-superseded-sweep', NOW + 10)
    await switchEntered1
    const readSweepVerdict = track(
      ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, sweepTurnId)
    )
    ctx.setAfter(Number.POSITIVE_INFINITY)
    release1()
    await ctx.rig.host.usageLimitContinue.tick()
    await eventually(() => expect(readSweepVerdict()).toBe('stays'))

    // 2. New work arrives in the session queue while the continuation send is in flight.
    ctx.setAfter(0)
    ctx.bumpState()
    let entered2!: () => void
    const switchEntered2 = new Promise<void>((r) => (entered2 = r))
    let sendCalled!: () => void
    const sendEntered = new Promise<void>((r) => (sendCalled = r))
    let release2!: () => void
    const gate2 = new Promise<void>((r) => (release2 = r))
    let queueHold: Promise<void> | undefined
    const origSend = ctx.rig.host.send
    ctx.rig.host.send = (...args) => {
      sendCalled()
      return origSend.apply(ctx.rig.host, args)
    }
    ctx.setSwitch(async ({ cuts }) => {
      entered2()
      queueHold = ctx.rig.host.collaboratorsForTests().serialize(SESSION, async () => {
        await gate2
        await ctx.journal.appendItem(
          { provider: 'orca', clientMessageId: 'user-supersedes-inflight' },
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'new work in flight' }] },
          { fence: ctx.fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      })
      switchCommits += 1
      return { ...cuts[0], movedTo: 'acct-3@example.test', handled: cuts }
    })
    await ctx.startTurn('turn-superseded-inflight')
    const inflightTurnId = await ctx.failWithUsageLimit('turn-superseded-inflight', NOW + 20)
    await switchEntered2
    const readInflightVerdict = track(
      ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, inflightTurnId)
    )
    await sendEntered
    ctx.rig.host.send = origSend
    release2()
    await queueHold
    await eventually(() => expect(readInflightVerdict()).toBe('stays'))

    // 3. In-chat provider switch invalidates the old cut while a switched verdict is pending.
    ctx.bumpState()
    let entered3!: () => void
    const switchEntered3 = new Promise<void>((r) => (entered3 = r))
    let release3!: () => void
    const gate3 = new Promise<void>((r) => (release3 = r))
    ctx.setSwitch(async ({ cuts }) => {
      entered3()
      await gate3
      await ctx.rig.host.close(SESSION, 'evict')
      await ctx.rig.store.updateRecord(SESSION, {
        kind: 'commit-provider-switch',
        commit: {
          provider: 'codex',
          accountHome: { variable: 'CODEX_HOME', path: '/tmp/orca-quiet-codex' },
          now: NOW + 35
        }
      })
      switchCommits += 1
      return { ...cuts[0], movedTo: 'acct-4@example.test', handled: cuts }
    })
    await ctx.startTurn('turn-superseded-provider')
    const providerTurnId = await ctx.failWithUsageLimit('turn-superseded-provider', NOW + 30)
    await switchEntered3
    const readProviderVerdict = track(
      ctx.rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, providerTurnId)
    )
    release3()
    await ctx.rig.host.usageLimitContinue.tick()
    await eventually(() => expect(readProviderVerdict()).toBe('stays'))
    expect(switchCommits).toBe(3)
    expect(ctx.rig.dispatch).not.toHaveBeenCalled()
  } finally {
    await ctx.rig.dispose()
  }
})

it.each([
  [true, false],
  [false, false],
  [true, true]
])(
  'waits for acceptance when another chat selected the account (reset %s, idle eviction %s)',
  async (reset, evict) => {
    const ctx = await setupQuietSwitchRig('codex')
    const gate = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    const host = ctx.rig.host
    const send = host.send.bind(host)
    let sends = 0
    host.send = async (...args) => {
      sends++
      entered.resolve()
      await gate.promise
      return send(...args)
    }
    try {
      await ctx.startTurn('late')
      if (reset) {
        ctx.selectOther()
      } else {
        ctx.setSwitch(async () => {
          ctx.selectOther()
          return undefined
        })
      }
      const turn = await ctx.failWithUsageLimit('late', NOW + 1000, reset)
      const verdicts: unknown[] = []
      const observe = () =>
        host.usageLimitContinue.awaitLimitSwitch(SESSION, turn).then((v) => verdicts.push(v))
      const first = observe()
      await entered.promise
      const second = observe()
      await host.collaboratorsForTests().clientDelivery.drainStatusWrites()
      expect(verdicts).toEqual([])
      expect(ctx.completions).toEqual([])
      if (evict) {
        const previous = ctx.fence()
        await host.serialize(SESSION, () =>
          host
            .collaboratorsForTests()
            .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
        )
        expect(ctx.fence()).toBeGreaterThan(previous)
      }
      gate.resolve()
      if (evict) {
        await eventually(async () => {
          await host.usageLimitContinue.tick()
          expect(sends).toBe(2)
        })
      }
      await Promise.all([first, second])
      expect(verdicts).toEqual(['moved', 'moved'])
      await ctx.settleContinuations()
      await host.usageLimitContinue.tick()
      expect(sends).toBe(evict ? 2 : 1)
      expect(await host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
    } finally {
      gate.resolve()
      await ctx.rig.dispose()
    }
  }
)

it('retries stale account attribution without rediscovering clean running-root candidates', async () => {
  const ctx = await setupQuietSwitchRig('codex')
  try {
    await appendUsageLimitedTurn(ctx.journal, { fence: ctx.fence(), resetsAt: RESET })
    await ctx.rig.restartHostProcess()
    const { host } = ctx.rig
    const { sessions, deps } = host.collaboratorsForTests()
    expect(sessions.has(SESSION)).toBe(false)
    // Let startup recovery drain before counting the tick's reader requests.
    await host.usageLimitContinue.recoverUnopenedRoots([])

    using reads = vi.spyOn(deps.journalDatabase.readers, 'database')
    let witness = 'before'
    deps.usageLimitAutoContinue!.accountWitness = () => witness
    ctx.setSwitch(async () => {
      witness = 'after'
      return undefined
    })
    const attributed: string[] = []
    deps.launchAccountHome = async (record) => {
      attributed.push(witness)
      return record.accountHome
    }

    await host.usageLimitContinue.tick()
    await eventually(() => expect(attributed).toEqual(['before', 'after']))
    await host.usageLimitContinue.recoverUnopenedRoots([])

    expect(
      reads.mock.calls
        .map(([operation]) => operation)
        .filter(({ kind }) => kind === 'running-root-chats')
    ).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})

it.each([false, true])(
  'waits past a pre-failure sweep when following the selected account (concurrent limit %s)',
  async (concurrent) => {
    const ctx = await setupQuietSwitchRig('codex')
    const { host, store } = ctx.rig
    const gate = Promise.withResolvers<void>()
    try {
      const peer = 'session-beta'
      const ids = concurrent ? [peer, SESSION] : [SESSION]
      if (concurrent) {
        const envelope = { ...hostTestAttachParams(null).envelope, sessionId: peer }
        const params = hostTestAttachParams(null, {
          envelope,
          accountHome: store.getRecord(SESSION)!.accountHome
        })
        expect(await host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
        await host.setSessionTabVisibility(peer, true)
        await eventually(() =>
          expect(host.collaboratorsForTests().sessions.get(peer)?.child?.phase).toBe('ready')
        )
      }
      await ctx.startTurn('late')
      let moves = 0
      if (concurrent) {
        ctx.setSwitch(async ({ cuts }) => {
          if (moves) {
            return undefined
          }
          moves++
          return { ...cuts[0], handled: [cuts[0]], movedTo: 'B' }
        })
      } else {
        ctx.selectOther()
      }
      const { clientDelivery } = host.collaboratorsForTests()
      const read = clientDelivery.readUsageLimitCut.bind(clientDelivery)
      const reading = Promise.withResolvers<void>()
      vi.spyOn(clientDelivery, 'readUsageLimitCut').mockImplementationOnce(async (...args) => {
        const before = await read(...args)
        reading.resolve()
        await gate.promise
        return before
      })
      const sweeping = host.usageLimitContinue.tick()
      await reading.promise
      for (const id of ids) {
        const { journal } = await host.conversation(id)
        await appendUsageLimitedTurn(journal, {
          name: 'late',
          fence: store.getRecord(id)!.lease.runtimeFence,
          resetsAt: RESET
        })
      }
      const turn = agentJournalItemKey({ provider: 'orca', clientMessageId: 'late' })
      const verdicts = ids.map((id) => host.usageLimitContinue.awaitLimitSwitch(id, turn))
      gate.resolve()
      await sweeping
      await host.usageLimitContinue.tick()
      expect(await Promise.all(verdicts)).toEqual(concurrent ? ['moved', 'moved'] : ['moved'])
      expect(moves).toBe(concurrent ? 1 : 0)
    } finally {
      gate.resolve()
      await ctx.rig.dispose()
    }
  }
)

it('waits for the switch when a revision invalidates the failed turn read', async () => {
  const ctx = await setupQuietSwitchRig('claude')
  const { journal, rig } = ctx
  try {
    ctx.setSwitch(async ({ cuts }) => ({ ...cuts[0], movedTo: 'B', handled: cuts }))
    const name = 'late'
    const fence = ctx.fence()
    await ctx.startTurn(name)
    await appendUsageLimitedTurn(journal, { name, fence, resetsAt: RESET })
    const turn = { provider: 'orca' as const, clientMessageId: name }
    const observer = journal.reads.observer.bind(journal.reads)
    vi.spyOn(journal.reads, 'observer').mockImplementationOnce(async (...args) => {
      const snapshot = await observer(...args)
      await journal.appendItem(
        turn,
        {
          kind: 'turn',
          turnId: name,
          providerTurnId: name,
          state: 'completed',
          outcome: 'failure',
          startedAt: NOW,
          completedAt: NOW,
          durationMs: 459
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      return snapshot
    })
    expect(
      await rig.host.usageLimitContinue.awaitLimitSwitch(SESSION, agentJournalItemKey(turn))
    ).toBe('moved')
  } finally {
    await rig.dispose()
  }
})

it('keeps the verdict pending when Claude saves its resume point during attribution', async () => {
  const ctx = await setupQuietSwitchRig('claude')
  const { host, store } = ctx.rig
  try {
    await ctx.startTurn('late')
    const leaf = '1d8cc35c-cf72-4820-b8b3-3b92ac2ae64f'
    const launch = host.deps.launchAccountHome!
    host.deps.launchAccountHome = async (record) => {
      host.deps.launchAccountHome = launch
      await store.updateRecord(SESSION, {
        kind: 'resume-point',
        args: {
          fence: ctx.fence(),
          handle: claudeProviderHandle(record.providerHandleChain.at(-1)!.handle.nativeId, leaf),
          now: NOW + 20
        }
      })
      return launch(record)
    }
    ctx.setSwitch(async ({ cuts }) => ({ ...cuts[0], movedTo: 'B', handled: cuts }))
    const turn = await ctx.failWithUsageLimit('late', NOW + 10)
    expect(await host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
    await ctx.settleContinuations()
    const chain = store.getRecord(SESSION)!.providerHandleChain
    expect(chain[0].handle.resumeCursor).toBe(leaf)
    expect(chain.at(-1)).toMatchObject({
      origin: 'resumed',
      handle: { nativeId: chain[0].handle.nativeId }
    })
    expect(ctx.completions).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})

it('follows the selected account when its old agent retires during attribution', async () => {
  const ctx = await setupQuietSwitchRig('claude')
  const { host } = ctx.rig
  try {
    await ctx.startTurn('late')
    ctx.selectOther()
    const launch = host.deps.launchAccountHome!
    host.deps.launchAccountHome = async (record) => {
      host.deps.launchAccountHome = launch
      await host.serialize(SESSION, () =>
        host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      return launch(record)
    }
    const turn = await ctx.failWithUsageLimit('late', NOW + 10)
    expect(await host.usageLimitContinue.awaitLimitSwitch(SESSION, turn)).toBe('moved')
    await ctx.settleContinuations()
    expect(ctx.completions).toEqual([])
  } finally {
    await ctx.rig.dispose()
  }
})
