import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  readAgentSessionFailureFact,
  type AgentSessionFailureFact,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../../agent-session-journal/store/journal-store'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import type { UsageLimitFallbackEntry } from '../../recovery/structured-agent-session-usage-limit-fallback-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import { FALLBACK_RETRY_MS } from '../../recovery/structured-agent-session-usage-limit-fallback-move-of'
import { moveBotChatOffUnresponsiveAgent } from '../../../../bots/bot-agent-fallback'
import { ChatWorkerMoves } from '../../../../runtime/orchestration/workers/turn-stops/chat-worker-move'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { FALLBACK_REFUSED_SEND_CARRIED_MESSAGE } from '../../recovery/structured-agent-session-usage-limit-continue-message'

const ORDER: readonly StructuredAgentId[] = ['claude', 'codex']
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
})

type Turn = {
  name: string
  /** `interrupted` is a turn that ended with no verdict, the way a crash leaves one. */
  outcome?: 'failure' | 'cancellation' | 'success' | 'interrupted'
  failure?: AgentSessionFailureFact
  orcaStop?: true
  userItemId?: string
}

/** A finished root turn, with a status row of `failure` when given. */
async function appendTurn(journal: AgentSessionJournal, fence: number, turn: Turn): Promise<void> {
  const key = { provider: 'orca' as const, clientMessageId: turn.name }
  await journal.appendItem(
    key,
    {
      kind: 'turn',
      turnId: turn.name,
      providerTurnId: turn.name,
      ...(turn.outcome === 'interrupted'
        ? { state: 'interrupted' as const }
        : { state: 'completed' as const, outcome: turn.outcome ?? 'failure' }),
      startedAt: NOW,
      completedAt: NOW,
      ...(turn.userItemId ? { userItemId: turn.userItemId } : {})
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  if (turn.failure) {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: `${turn.name}-status` },
      {
        kind: 'status',
        ...agentSessionFailureWords(turn.failure, { surface: 'row' }),
        ...(turn.orcaStop ? { orcaStop: { cause: 'quit' as const } } : {})
      },
      { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(key) } }
    )
  }
}

/** A claude chat whose bot lists [claude, codex]: it may only move forward through that order. */
async function botChat(
  onRequestFailure?: StructuredAgentSessionHostDeps['onRequestFailure'],
  more: Pick<Parameters<typeof createQueuedMessageTestRig>[0] & {}, 'now'> &
    Partial<Pick<StructuredAgentSessionHostDeps, 'resolveSwitchAccountHome'>> & {
      candidates?: () => UsageLimitFallbackEntry[]
    } = {}
) {
  const events: string[] = []
  const usageLimitProviderFallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: (record) => {
      if (more.candidates) {
        return more.candidates()
      }
      const at = ORDER.indexOf(record.provider)
      return at === -1 ? [] : ORDER.slice(at + 1).map((agent) => ({ agent }))
    },
    begin: (id, to) => events.push(`begin ${id} ${to.agent}`),
    abort: (id) => events.push(`abort ${id}`)
  }
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...(onRequestFailure ? { onRequestFailure } : {}),
    ...(more.now ? { now: more.now } : {}),
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    hostDeps: {
      usageLimitProviderFallback,
      resolveSwitchAccountHome:
        more.resolveSwitchAccountHome ??
        (async (target) => (target === 'codex' ? CODEX_HOME : CLAUDE_HOME))
    }
  })
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = () => store.getRecord(SESSION)!.lease.runtimeFence
  // What the bots' failed-request hook calls.
  const moveUnresponsive = () => host.usageLimitContinue.fallback.moveUnresponsive(SESSION)
  return { host, store, journal, events, fence, moveUnresponsive }
}

it.each([
  ['could not start', 'failure', agentSessionFailureFact('providerStartFailed')],
  ['is not installed', 'failure', agentSessionFailureFact('cliMissing')],
  ['ended mid-turn', 'failure', agentSessionFailureFact('providerExited')],
  [
    'crashed, leaving the turn interrupted',
    'interrupted',
    agentSessionFailureFact('providerExited')
  ],
  ['found its provider busy', 'failure', agentSessionFailureFact('providerUnavailable')]
] as const)(
  'moves a bot chat whose agent %s to its next fallback agent, once',
  async (_name, outcome, failure) => {
    const { store, journal, events, fence, moveUnresponsive } = await botChat()
    await appendTurn(journal, fence(), { name: 'cut', outcome, failure })

    expect(await moveUnresponsive()).toBe('sent')
    expect(events).toEqual([`begin ${SESSION} codex`])
    await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
    expect((await journal.reads.pendingSubmissions()).map(({ origin }) => origin)).toEqual(['host'])
    // The same cut seen again sends nothing more.
    await moveUnresponsive()
    expect(events).toEqual([`begin ${SESSION} codex`])
  }
)

/** Holds each one-minute retry for the test to run, leaving every other timer as it is. */
function holdRetries(): (() => void)[] {
  const retries: (() => void)[] = []
  const setTimer = globalThis.setTimeout
  const holdRetry = (run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === FALLBACK_RETRY_MS) {
      retries.push(run)
    }
    return setTimer(run, ms === FALLBACK_RETRY_MS ? 2 ** 31 - 1 : ms, ...rest)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: holdRetry forwards to the real setTimeout and returns its handle.
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(holdRetry as typeof setTimeout)
  return retries
}

it('rechecks a move whose send was taken, and tries the next agent once its switch is refused', async () => {
  let now = NOW
  const retries = holdRetries()
  const { store, journal, events, fence, moveUnresponsive } = await botChat(undefined, {
    now: () => now,
    candidates: () => [{ agent: 'codex' }, { agent: 'claude', model: 'sonnet' }],
    resolveSwitchAccountHome: async (target) => {
      if (target === 'codex') {
        throw new Error('codex is signed out')
      }
      return CLAUDE_HOME
    }
  })
  await appendTurn(journal, fence(), {
    name: 'cut',
    outcome: 'failure',
    failure: agentSessionFailureFact('providerExited')
  })

  expect(await moveUnresponsive()).toBe('sent')
  expect(events).toEqual([`begin ${SESSION} codex`])
  const [sent] = (await journal.reads.pendingSubmissions()).map((send) => send.clientMessageId)
  await eventually(async () =>
    expect(
      readAgentSessionFailureFact((await journal.reads.submission(sent!))?.rejection)
    ).toMatchObject({ kind: 'agentSwitchFailed' })
  )
  expect(retries).toHaveLength(1)
  now += FALLBACK_RETRY_MS + 1_000
  retries[0]!()
  await eventually(() =>
    expect(events).toEqual([`begin ${SESSION} codex`, `begin ${SESSION} claude`])
  )
  await eventually(() => expect(store.getRecord(SESSION)?.options).toEqual({ model: 'sonnet' }))
})

it.each([
  ['crashed', ['sonnet', 'haiku']],
  ['hit its limit', ['sonnet', 'haiku']]
])(
  'moves a chat whose turn %s on past its own agent’s other models when that agent cannot start',
  async (why, models) => {
    let now = NOW
    const retries = holdRetries()
    const { host, store, journal, events, fence } = await botChat(
      (failure) => void moveBotChatOffUnresponsiveAgent(failure, rig!.host),
      {
        now: () => now,
        candidates: () => [
          ...models.map((model) => ({ agent: 'claude' as const, model })),
          { agent: 'codex' }
        ]
      }
    )
    const { usageLimitContinue: limits } = host
    await host.serialize(SESSION, () =>
      host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    // Each start is its own agent process, as in the app.
    const acquire = rig!.adapter.acquire.bind(rig!.adapter)
    vi.spyOn(rig!.adapter, 'acquire').mockImplementation(async (input) => ({
      ...(await acquire(input)),
      acquisitionGeneration: `generation-${input.fence}`
    }))
    const open = vi
      .spyOn(rig!.adapter, 'open')
      .mockRejectedValue(
        new AgentSessionStartFailure(
          new Error('exited'),
          'never',
          agentSessionFailureFact('providerStartFailed')
        )
      )
    const crashed = why === 'crashed'
    await (crashed
      ? appendTurn(journal, fence(), {
          name: 'cut',
          failure: agentSessionFailureFact('providerExited')
        })
      : appendUsageLimitedTurn(journal, {
          fence: fence(),
          name: 'cut',
          resetsAt: NOW + 6 * 3_600_000
        }))
    const cut = agentJournalItemKey({ provider: 'orca', clientMessageId: 'cut' })
    const moveOn = () => {
      const retry = retries.at(-1)
      return !crashed ? limits.tick() : retry ? retry() : limits.fallback.moveUnresponsive(SESSION)
    }
    for (const [at] of models.entries()) {
      await moveOn()
      await eventually(() => expect(open).toHaveBeenCalledTimes(at + 1))
      await eventually(async () => expect(await journal.reads.pendingSubmissions()).toEqual([]))
      // The failed-request hook reads the refused move before the next try.
      await host.serialize(SESSION, async () => {})
      expect(await limits.fallback.moveOf(SESSION, cut)).toEqual({ kind: 'due' })
      now += FALLBACK_RETRY_MS + 1_000
    }
    open.mockRestore()
    await moveOn()
    await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
    expect(events).toEqual([
      ...models.map(() => `begin ${SESSION} claude`),
      `begin ${SESSION} codex`
    ])
    // A run on the first turn follows its chat there.
    const [moved] = await journal.reads.pendingSubmissions()
    expect(await limits.fallback.moveOf(SESSION, cut)).toEqual({
      kind: 'moved',
      clientMessageId: moved?.clientMessageId
    })
  }
)

it('only moves forward: an agent at the end of the order stays put', async () => {
  const { store, journal, events, fence, moveUnresponsive } = await botChat()
  await appendTurn(journal, fence(), {
    name: 'crash-1',
    outcome: 'failure',
    failure: agentSessionFailureFact('providerExited')
  })
  await moveUnresponsive()
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  await appendTurn(journal, fence(), {
    name: 'crash-2',
    outcome: 'failure',
    failure: agentSessionFailureFact('providerExited')
  })

  expect(await moveUnresponsive()).toBe('none')
  expect(events).toEqual([`begin ${SESSION} codex`])
  expect(store.getRecord(SESSION)?.provider).toBe('codex')
})

it.each([
  ['an ordinary provider error', { failure: agentSessionFailureFact('providerRejected', {}) }],
  ['a response that failed', { failure: agentSessionFailureFact('providerResponseFailed') }],
  ['a safety stop', { failure: agentSessionFailureFact('providerSafetyStopped') }],
  ['a sign-in failure', { failure: agentSessionFailureFact('notSignedIn', {}) }],
  ['a person’s cancel', { outcome: 'cancellation', failure: agentSessionFailureFact('cancelled') }],
  [
    'Orca’s own stop',
    { outcome: 'failure', failure: agentSessionFailureFact('providerExited'), orcaStop: true }
  ],
  ['a finished turn', { outcome: 'success' }],
  [
    'a usage limit, which the sweep moves',
    { failure: agentSessionFailureFact('usageLimitReached', { usageLimit: {} }) }
  ]
] as const)('never moves a bot chat on %s', async (_name, turn) => {
  const { store, journal, events, fence, moveUnresponsive } = await botChat()
  await appendTurn(journal, fence(), { name: 'cut', ...turn })

  expect(await moveUnresponsive()).toBe('none')
  expect(events).toEqual([])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
  expect(await journal.reads.pendingSubmissions()).toEqual([])
})

it('never moves a crashed turn whose message a person sent to a picked agent', async () => {
  const { store, journal, events, fence, moveUnresponsive } = await botChat()
  const id = await rig!.workingSend({
    targetSelection: { agent: 'claude', options: { model: 'claude-opus-4-1' } }
  })
  await rig!.settleAccepted(id, 'user-item-1')
  const accepted = await journal.reads.submission(id)
  await appendTurn(journal, fence(), {
    name: 'cut',
    outcome: 'failure',
    failure: agentSessionFailureFact('providerExited'),
    userItemId: accepted!.providerItemId!
  })
  expect(await journal.reads.unresponsiveCut()).toMatchObject({ explicitPick: true })

  expect(await moveUnresponsive()).toBe('none')
  expect(events).toEqual([])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
})

it('never moves a crashed turn from before a person switched the chat’s agent', async () => {
  const { host, store, journal, events, fence, moveUnresponsive } = await botChat()
  await appendTurn(journal, fence(), {
    name: 'cut',
    outcome: 'failure',
    failure: agentSessionFailureFact('providerExited')
  })
  await host.close(SESSION, 'evict')
  await store.updateRecord(SESSION, {
    kind: 'commit-provider-switch',
    commit: { provider: 'claude', accountHome: CLAUDE_HOME, now: NOW + 1 }
  })
  await host.conversation(SESSION)

  expect(await moveUnresponsive()).toBe('none')
  expect(events).toEqual([])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
})

/** A send the chat's agent never took, refused for `failure` before any turn ran. */
async function refusedSend(
  failure: SubmissionRejectionFact,
  targetSelection?: Parameters<QueuedMessageTestRig['workingSend']>[0]
): Promise<string> {
  const id = await rig!.workingSend(targetSelection)
  await rig!.host.mutations.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: id,
    state: 'rejected',
    ...agentSessionFailureWords(failure, { surface: 'rejection' })
  })
  return id
}

it.each([
  ['could not start', agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true })],
  ['is not installed', agentSessionFailureFact('cliMissing', { neverReachedAgent: true })],
  [
    'cannot run its command',
    agentSessionFailureFact('agentCommandNotRunnable', { neverReachedAgent: true })
  ]
] as const)(
  'moves a bot chat whose send was refused because its agent %s',
  async (_name, failure) => {
    const { store, journal, events, host } = await botChat()
    const id = await refusedSend(failure)

    expect(
      await host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
    ).toBe('sent')
    expect(events).toEqual([`begin ${SESSION} codex`])
    await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
    const pending = await journal.reads.pendingSubmissions()
    expect(pending.map(({ origin }) => origin)).toEqual(['host'])
    // The move carries the message its agent never took to the next one.
    const moved = await journal.reads.itemBody(
      agentJournalSubmissionKey(pending[0]!.clientMessageId)
    )
    expect(moved?.kind === 'message' && moved.blocks).toEqual([
      { type: 'text', text: FALLBACK_REFUSED_SEND_CARRIED_MESSAGE },
      { type: 'text', text: 'work on this' }
    ])
  }
)

it('never moves a refused send once a person sent again after it', async () => {
  const { store, events, host } = await botChat()
  const id = await refusedSend(
    agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true })
  )
  await rig!.send('a newer message').result

  expect(
    await host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
  ).toBe('none')
  expect(events).toEqual([])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
})

it('moves a bot chat on the refused send its failed-request hook reports', async () => {
  const moves = new ChatWorkerMoves()
  // The production route: chat worker moves forward each failure to the bot hook.
  const { store, events } = await botChat((failure) =>
    moves.forward(
      failure,
      () => {},
      (forwarded) => moveBotChatOffUnresponsiveAgent(forwarded, rig!.host)
    )
  )
  await refusedSend(agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true }))

  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  expect(events).toEqual([`begin ${SESSION} codex`])
})

it('moves a bot chat whose agent crashed mid-turn, once the exit cleanup saved the turn', async () => {
  const { host, store, journal, events, fence } = await botChat((failure) =>
    moveBotChatOffUnresponsiveAgent(failure, rig!.host)
  )
  await rig!.settleAccepted(await rig!.workingSend(), 'user-item-1')
  await journal.appendItem(
    { provider: 'codex', threadId: 'thread-1', turnId: 'working-turn', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'working-turn',
      state: 'running',
      startedAt: NOW,
      userItemId: 'user-item-1'
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const child = host.collaboratorsForTests().sessions.get(SESSION)!.child!
  await host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    fence: child.fence,
    acquisitionGeneration: child.generation!,
    cause: 'unexpected-exit',
    reason: 'agent process exited unexpectedly'
  })

  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  expect(events).toEqual([`begin ${SESSION} codex`])
})

it.each([
  [
    'a sign-in failure',
    agentSessionFailureFact('notSignedIn', { neverReachedAgent: true }),
    undefined
  ],
  ['an ordinary provider refusal', agentSessionFailureFact('providerRejected', {}), undefined],
  [
    'a send a person aimed at a picked agent',
    agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true }),
    { targetSelection: { agent: 'claude' as const, options: { model: 'claude-opus-4-1' } } }
  ]
] as const)('never moves a bot chat whose send was refused on %s', async (_name, failure, pick) => {
  const { store, events, host } = await botChat()
  const id = await refusedSend(failure, pick)

  expect(
    await host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
  ).toBe('none')
  expect(events).toEqual([])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
})

/** A message a person queued during a turn, drained by Orca after it and refused as the agent could not start. */
async function refusedQueuedSend(
  { journal, fence, host }: Awaited<ReturnType<typeof botChat>>,
  text: string,
  options: Parameters<QueuedMessageTestRig['send']>[2] = {}
): Promise<string> {
  const workingTurn = (state: 'running' | 'completed') =>
    journal.appendItem(
      { provider: 'codex', threadId: 'thread-1', turnId: 'working-turn', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'working-turn',
        startedAt: NOW,
        userItemId: 'user-item-1',
        ...(state === 'running' ? { state } : { state, completedAt: NOW })
      },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await rig!.settleAccepted(await rig!.workingSend(), 'user-item-1')
  await workingTurn('running')
  const queued = await rig!.send(text, 'queue-if-active', options).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error(`expected the message to queue, got ${JSON.stringify(queued)}`)
  }
  await workingTurn('completed')
  const { messageId } = queued.value.queued
  // The queue drains it after the turn ends, on its own schedule.
  let handed = ''
  await eventually(async () => {
    handed = await rig!.handoffId(messageId)
  })
  expect((await journal.reads.submission(handed))?.origin).toBe('host')
  await host.mutations.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: handed,
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  })
  return handed
}

it('never moves a bot chat whose refused send was a person’s queued pick that Orca drained', async () => {
  const chat = await botChat()
  const id = await refusedQueuedSend(chat, 'use the bigger model', {
    targetSelection: { agent: 'claude', options: { model: 'claude-opus-4-1' } }
  })

  expect(
    await chat.host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
  ).toBe('none')
  expect(chat.events).toEqual([])
  expect(chat.store.getRecord(SESSION)?.provider).toBe('claude')
})

it('carries a refused message that Orca had drained from the queue', async () => {
  const chat = await botChat()
  const id = await refusedQueuedSend(chat, 'the queued work')

  expect(
    await chat.host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
  ).toBe('sent')
  expect((await pendingBody(chat.journal))?.blocks).toContainEqual({
    type: 'text',
    text: 'the queued work'
  })
})

it('moves a bot chat whose turn Orca stopped as hung, and only that turn', async () => {
  const { store, journal, events, fence, host } = await botChat()
  await appendTurn(journal, fence(), {
    name: 'hang',
    outcome: 'cancellation',
    failure: agentSessionFailureFact('cancelled')
  })
  const move = (hungTurn: string) =>
    host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { hungTurn })

  expect(await move('orca:an-earlier-turn')).toBe('none')
  expect(events).toEqual([])
  expect(await move('orca:hang')).toBe('sent')
  expect(events).toEqual([`begin ${SESSION} codex`])
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
})

it.each([
  ['the watchdog’s own Stop moves', 'bot-chat-stall', 'sent'],
  ['a person’s Stop keeps', 'client-1', 'waiting']
] as const)('%s a bot chat off its hung turn', async (_name, callerKey, outcome) => {
  const { store, journal, fence, host } = await botChat()
  const id = await rig!.workingSend()
  await rig!.settleAccepted(id, 'user-item-1')
  const userItemId = (await journal.reads.submission(id))!.providerItemId!
  const hang = (state: 'running' | 'cancelled') =>
    journal.appendItem(
      { provider: 'orca', clientMessageId: 'hang' },
      {
        kind: 'turn',
        turnId: 'hang',
        providerTurnId: 'hang',
        startedAt: NOW,
        userItemId,
        ...(state === 'running'
          ? { state }
          : { state: 'completed' as const, outcome: 'cancellation' as const, completedAt: NOW })
      },
      { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await hang('running')
  expect((await rig!.stop(undefined, { callerKey })).ok).toBe(true)
  await hang('cancelled')
  // The Stop ends the agent; the move launches the next one once it has.
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeNull()
  )
  expect((await journal.queuedMessages.userStopInForce())?.event.caller).toBe(callerKey)

  expect(
    await host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { hungTurn: 'orca:hang' })
  ).toBe(outcome)
  await eventually(() =>
    expect(store.getRecord(SESSION)?.provider).toBe(outcome === 'sent' ? 'codex' : 'claude')
  )
})

it.each([
  ['an ordinary turn', undefined, true],
  [
    'a turn a person aimed at a picked model',
    { targetSelection: { agent: 'claude' as const, options: { model: 'claude-opus-4-1' } } },
    false
  ]
] as const)('lets Orca stop a hung turn only when it may move it: %s', async (_name, pick, may) => {
  const { journal, fence, host } = await botChat()
  const id = await rig!.workingSend(pick)
  await rig!.settleAccepted(id, 'user-item-1')
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'hang' },
    {
      kind: 'turn',
      turnId: 'hang',
      providerTurnId: 'hang',
      state: 'running',
      startedAt: NOW,
      userItemId: (await journal.reads.submission(id))!.providerItemId!
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  expect(await host.usageLimitContinue.fallback.mayStopHungTurn(SESSION, 'orca:hang')).toBe(may)
  expect(await host.usageLimitContinue.fallback.mayStopHungTurn(SESSION, 'orca:other')).toBe(false)
})

const MEMBER: NonNullable<AgentJournalMessageItem['asker']> = {
  source: 'slack',
  userId: 'U2',
  name: 'Member',
  role: 'member',
  place: { kind: 'channel', id: 'C1' }
}
const START_FAILED = agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true })

/** The body of the newest send still waiting on its agent. */
async function pendingBody(journal: AgentSessionJournal) {
  const pending = (await journal.reads.pendingSubmissions()).at(-1)!
  const body = await journal.reads.itemBody(agentJournalSubmissionKey(pending.clientMessageId))
  return body?.kind === 'message' ? body : undefined
}

it.each([
  ['a named member', { origin: 'connector', asker: MEMBER }, [MEMBER]],
  ['a connector sender Orca can’t name', { origin: 'connector' }, [null]],
  [
    'someone else’s paired device',
    { typedBy: { by: 'device', deviceId: 'd1', own: false } },
    [null]
  ],
  ['the owner', {}, undefined]
] as const)('a move carrying a refused message acts for %s', async (_name, sender, askers) => {
  const { journal, host } = await botChat()
  const id = await refusedSend(START_FAILED, { internal: true, personsMessage: true, ...sender })

  expect(
    await host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
  ).toBe('sent')
  expect((await pendingBody(journal))?.carriedAskers).toEqual(askers)
})

it('keeps a refused message’s quoted words and picked skills on the move that carries it', async () => {
  const { journal, host } = await botChat()
  const skills = [{ name: 'review', path: '/skills/review/SKILL.md' }]
  const id = await refusedSend(START_FAILED, {
    internal: true,
    personsMessage: true,
    quoted: [[5, 12]],
    skills
  })

  expect(
    await host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend: id })
  ).toBe('sent')
  const body = await pendingBody(journal)
  const words = messageWords(body!)
  expect(body?.quoted?.map(([start, end]) => words.slice(start, end))).toEqual(['on this'])
  expect(body?.skills).toEqual(skills)
})

it('tries the next agent with the refused message, still its sender’s, when the first switch fails', async () => {
  let now = NOW
  const retries = holdRetries()
  const { host, store, journal, events } = await botChat(
    (failure) => moveBotChatOffUnresponsiveAgent(failure, rig!.host),
    {
      now: () => now,
      candidates: () => [{ agent: 'codex' }, { agent: 'claude', model: 'sonnet' }],
      resolveSwitchAccountHome: async (target) => {
        if (target === 'codex') {
          throw new Error('codex is signed out')
        }
        return CLAUDE_HOME
      }
    }
  )
  await refusedSend(START_FAILED, {
    internal: true,
    personsMessage: true,
    origin: 'connector',
    asker: MEMBER
  })
  await eventually(() => expect(events).toEqual([`begin ${SESSION} codex`]))
  await eventually(async () => expect(await journal.reads.pendingSubmissions()).toEqual([]))
  // The failed-request hook reads the lost move too, before the retry runs.
  await host.serialize(SESSION, async () => {})
  await eventually(() => expect(retries).toHaveLength(1))
  now += FALLBACK_RETRY_MS + 1_000
  retries[0]!()

  await eventually(() =>
    expect(events).toEqual([`begin ${SESSION} codex`, `begin ${SESSION} claude`])
  )
  await eventually(() => expect(store.getRecord(SESSION)?.options).toEqual({ model: 'sonnet' }))
  const body = await pendingBody(journal)
  expect(body?.blocks.at(-1)).toEqual({ type: 'text', text: 'work on this' })
  expect(body?.carriedAskers).toEqual([MEMBER])
})

it('tells the chat’s open requests once no retry of its move waits', async () => {
  let now = NOW
  const retries = holdRetries()
  const { host, journal } = await botChat(
    (failure) => void moveBotChatOffUnresponsiveAgent(failure, rig!.host),
    {
      now: () => now,
      candidates: () => [{ agent: 'codex' }],
      resolveSwitchAccountHome: async () => {
        throw new Error('codex is signed out')
      }
    }
  )
  const told = vi.fn()
  host.usageLimitContinue.onDispositionChange(told)
  await refusedSend(START_FAILED)
  await eventually(() => expect(retries).toHaveLength(1))
  await eventually(async () => expect(await journal.reads.pendingSubmissions()).toEqual([]))
  await host.serialize(SESSION, async () => {})
  const { fallback } = host.usageLimitContinue
  expect(fallback.isMovingUnresponsive(SESSION)).toBe(true)
  expect(told).not.toHaveBeenCalled()

  now += FALLBACK_RETRY_MS + 1_000
  retries.at(-1)!()
  await eventually(() => expect(told).toHaveBeenCalledWith(SESSION))
  expect(fallback.isMovingUnresponsive(SESSION)).toBe(false)
})

it('carries the refused message on when the agent it moved to cannot start either', async () => {
  const { host, store, journal, events } = await botChat(undefined, {
    candidates: () => [{ agent: 'codex' }, { agent: 'claude', model: 'sonnet' }]
  })
  const move = (refusedSend: string) =>
    host.usageLimitContinue.fallback.moveUnresponsive(SESSION, { refusedSend })
  expect(await move(await refusedSend(START_FAILED))).toBe('sent')
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  const [moved] = await journal.reads.pendingSubmissions()
  await host.mutations.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: moved!.clientMessageId,
    state: 'rejected',
    ...agentSessionFailureWords(START_FAILED, { surface: 'rejection' })
  })

  expect(await move(moved!.clientMessageId)).toBe('sent')
  expect(events).toEqual([`begin ${SESSION} codex`, `begin ${SESSION} claude`])
  expect((await pendingBody(journal))?.blocks).toEqual([
    { type: 'text', text: FALLBACK_REFUSED_SEND_CARRIED_MESSAGE },
    { type: 'text', text: 'work on this' }
  ])
})
