import { afterEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact,
  type SubmissionRejectionFact
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../../agent-session-journal/store/journal-store'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { moveBotChatOffUnresponsiveAgent } from '../../../../bots/bot-agent-fallback'

const ORDER: readonly StructuredAgentId[] = ['claude', 'codex']
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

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
async function botChat(onRequestFailure?: StructuredAgentSessionHostDeps['onRequestFailure']) {
  const events: string[] = []
  const usageLimitProviderFallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: (record) => {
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
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    hostDeps: {
      usageLimitProviderFallback,
      resolveSwitchAccountHome: async (target) => (target === 'codex' ? CODEX_HOME : CLAUDE_HOME)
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
    expect((await journal.reads.pendingSubmissions()).map(({ origin }) => origin)).toEqual(['host'])
  }
)

it('moves a bot chat on the refused send its failed-request hook reports', async () => {
  const { store, events } = await botChat((failure) =>
    moveBotChatOffUnresponsiveAgent(failure, rig!.host)
  )
  await refusedSend(agentSessionFailureFact('providerStartFailed', { neverReachedAgent: true }))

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
