import { afterEach, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournal } from '../../../agent-session-journal/journal-store'
import type { StructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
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

const ORDER: readonly StructuredAgentId[] = ['claude', 'codex']
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

type Turn = {
  name: string
  outcome?: 'failure' | 'cancellation' | 'success'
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
      state: 'completed',
      outcome: turn.outcome ?? 'failure',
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
async function botChat() {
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
