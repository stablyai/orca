import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { expect, it, vi } from 'vitest'
import {
  agentJournalSubmissionKey,
  agentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { botTurnStartFailureFlags } from '../../bots/turns/bot-turn-failure-fields'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { AgentSessionPreDispatchError } from '../../native-chat/agent-session-wire/operations/structured-agent-session-operation-settlement'
import type { UsageLimitFallbackEntry } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-fallback-types'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies
} from '../../bots/runs/bot-run-results'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import { makeDeliveryDeps } from '../../bots/runs/bot-run-background-work.test-fixture'

/** `fallbacks` is read on each pass, so a test can change the bot's fallback agents midway. */
async function setup(
  hops: number,
  onSwitch?: () => void,
  fallbacks: UsageLimitFallbackEntry[] = []
) {
  let postponed = false
  let n = 0
  let clock = NOW + 1000
  const homes = ['/A', '/B', '/C']
  const home = () => ({ variable: 'CLAUDE_CONFIG_DIR' as const, path: homes[n] })
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: home() },
    acquiredAccountHome: home,
    now: () => clock,
    hostDeps: {
      usageLimitProviderFallback: {
        candidates: () => [...fallbacks],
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
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            onwardAccount: () => (n === 1 ? homes[n] : undefined),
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
  const turn = async (
    msg: string,
    name: string,
    kind: 'running' | 'limit' | 'ok' | 'failed',
    at: number
  ) => {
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
    id,
    turn,
    cutFollowUp,
    continued,
    home: () => homes[n],
    /** A postponed move is retried a minute later. */
    postponeMoves: (on: boolean) => {
      postponed = on
    },
    send,
    bot: (fallbackWait?: { waitMs?: number; recheckMs?: number }) =>
      watchBotTurnEnds(host, {
        waitForBackgroundWork: true,
        followsLimit: host,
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
it('does not count a usage failure without a switch as a failed switch', async () => {
  const t = await setup(0)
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

it('follows a fallback move before another account', async () => {
  const t = await setup(1, undefined, [{ agent: 'claude', model: 'sonnet' }])
  try {
    const end = t.bot()
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const move = await t.continued(2)
    expect(t.home()).toBe('/A')
    await t.turn(move, 'b', 'ok', NOW + 2000)
    const result = await end
    expect(result).toMatchObject({ outcome: 'success', message: 'answer b' })
    expect(result.followedLimit).toBeUndefined()
  } finally {
    await t.rig.dispose()
  }
})

it('keeps waiting for the reset after its wait for a fallback move is over', async () => {
  const t = await setup(0, undefined, [{ agent: 'claude', model: 'sonnet' }])
  try {
    const limits = t.host.usageLimitContinue
    const waiting = Promise.withResolvers<void>()
    vi.spyOn(limits, 'awaitLimitSwitch').mockResolvedValue('held')
    const disposition = vi.spyOn(limits, 'disposition').mockImplementation(async () => {
      waiting.resolve()
      return 'pending'
    })
    t.postponeMoves(true)
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const end = t.bot({ waitMs: 50 })
    await waiting.promise
    const asked = disposition.mock.calls.length
    limits.switchSettled(SESSION)
    await vi.waitFor(() => expect(disposition.mock.calls.length).toBeGreaterThan(asked))
    expect(await Promise.race([end, 'still waiting'])).toBe('still waiting')
    t.postponeMoves(false)
    t.clock(NOW + 120_000)
    const late = await t.continued(2)
    await t.turn(late, 'b', 'ok', NOW + 121_000)
    expect(await end).toMatchObject({ outcome: 'success', message: 'answer b' })
  } finally {
    await t.rig.dispose()
  }
})

it('follows an account switch, then a fallback move, and never goes back to the switch', async () => {
  const fallbacks: UsageLimitFallbackEntry[] = []
  const t = await setup(1, undefined, fallbacks)
  try {
    const end = t.bot()
    await t.turn(t.id, 'a', 'limit', NOW + 500)
    const switched = await t.continued(2)
    expect(t.home()).toBe('/B')
    fallbacks.push({ agent: 'claude', model: 'sonnet' })
    t.clock(NOW + 3000)
    await t.turn(switched, 'b', 'limit', NOW + 2000)
    const moved = await t.continued(3)
    fallbacks.length = 0
    t.clock(NOW + 5000)
    await t.turn(moved, 'c', 'limit', NOW + 4000)
    await t.host.usageLimitContinue.tick()
    expect(await end).toMatchObject({
      outcome: 'failure',
      turnItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: 'c' }),
      followedLimit: true
    })
  } finally {
    await t.rig.dispose()
  }
})
