import { afterEach, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  readAgentSessionFailureFact
} from '#shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHostDeps } from '../structured-agent-session-host-types'
import type {
  UsageLimitFallbackEntry,
  UsageLimitFallbackFrom
} from '../../recovery/structured-agent-session-usage-limit-fallback-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { pickComposerModel } from './structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import {
  appendFailedTurn,
  appendUsageLimitedTurn
} from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 6 * 60 * 60_000
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A claude chat with fallback agents [codex], stopped by `fail` well before its reset. */
async function limitedChat(
  fail: (journal: Parameters<typeof appendUsageLimitedTurn>[0], fence: number) => Promise<void>,
  fallbackAgents: readonly ('codex' | 'gemini' | UsageLimitFallbackEntry)[] = ['codex'],
  more: Pick<Parameters<typeof createQueuedMessageTestRig>[0] & {}, 'now'> &
    Partial<Pick<StructuredAgentSessionHostDeps, 'resolveSwitchAccountHome'>> = {}
) {
  const events: string[] = []
  const moves: { from?: UsageLimitFallbackFrom; to: UsageLimitFallbackEntry }[] = []
  const sends: string[] = []
  const usageLimitProviderFallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: () =>
      fallbackAgents.map((step) => (typeof step === 'string' ? { agent: step } : step)),
    begin: (id, to, send, from) => {
      sends.push(send)
      events.push(`begin ${id} ${to.agent}`)
      moves.push({ from, to })
    },
    sent: (record) => events.push(`sent ${record.sessionId}`),
    abort: (id) => events.push(`abort ${id}`)
  }
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...(more.now ? { now: more.now } : {}),
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    hostDeps: {
      usageLimitProviderFallback,
      isProviderSwitchReleased: () => true,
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
  await fail(journal, store.getRecord(SESSION)!.lease.runtimeFence)
  return { host, store, journal, events, moves, sends }
}

it('continues a usage-limited chat on its next fallback agent before the limit resets', async () => {
  const { host, store, journal, events } = await limitedChat((journal, fence) =>
    appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  )
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`, `sent ${SESSION}`])
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  expect(store.getRecord(SESSION)?.sessionId).toBe(SESSION)
  expect((await journal.reads.pendingSubmissions()).map(({ origin }) => origin)).toEqual(['host'])
  await host.usageLimitContinue.tick()
  expect((await journal.reads.pendingSubmissions()).length).toBeLessThanOrEqual(1)
})

it('moves on to the next entry when the first one’s account lookup fails after the send', async () => {
  let now = NOW
  const { host, events, store, journal, sends } = await limitedChat(
    (journal, fence) => appendUsageLimitedTurn(journal, { fence, resetsAt: RESET }),
    ['codex', { agent: 'claude', model: 'sonnet' }],
    {
      now: () => now,
      resolveSwitchAccountHome: async (target) => {
        if (target === 'codex') {
          throw new Error('codex is signed out')
        }
        return CLAUDE_HOME
      }
    }
  )
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`, `sent ${SESSION}`])
  await eventually(async () =>
    expect(
      readAgentSessionFailureFact((await journal.reads.submission(sends[0]))?.rejection)
    ).toMatchObject({
      kind: 'agentSwitchFailed'
    })
  )
  now += 61_000
  await host.usageLimitContinue.tick()
  expect(events.slice(2)).toEqual([`begin ${SESSION} claude`, `sent ${SESSION}`])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
})

it('moves on to the next entry when its own agent fails to start on another model', async () => {
  let now = NOW
  const { host, events, store, journal, sends } = await limitedChat(
    (journal, fence) => appendUsageLimitedTurn(journal, { fence, resetsAt: RESET }),
    [{ agent: 'claude', model: 'sonnet' }, 'codex'],
    { now: () => now }
  )
  await host.serialize(SESSION, () =>
    host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  vi.spyOn(rig!.adapter, 'open').mockRejectedValueOnce(new Error('temporary open failure'))
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} claude`, `sent ${SESSION}`])
  await eventually(async () =>
    expect((await journal.reads.submission(sends[0]))?.rejection).toBeDefined()
  )
  now += 61_000
  await host.usageLimitContinue.tick()
  expect(events.slice(2)).toEqual([`begin ${SESSION} codex`, `sent ${SESSION}`])
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
})

it('moves a chat onto its fallback entry’s model and effort', async () => {
  const { host, store } = await limitedChat(
    (journal, fence) => appendUsageLimitedTurn(journal, { fence, resetsAt: RESET }),
    [{ agent: 'codex', model: 'gpt-5.5', effort: 'high' }]
  )
  await host.usageLimitContinue.tick()
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  expect(store.getRecord(SESSION)?.options).toMatchObject({ model: 'gpt-5.5', effort: 'high' })
})

it('moves a chat onto another model of its own agent, telling the move it came from', async () => {
  const { host, events, moves } = await limitedChat(
    async (journal, fence) => {
      await rig!.store.replaceSessionOptions({
        sessionId: SESSION,
        fence: rig!.store.getConversation(SESSION)!.currentFence,
        options: { model: 'opus', effort: 'high' },
        now: NOW
      })
      await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
    },
    [{ agent: 'claude', model: 'sonnet' }]
  )
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} claude`, `sent ${SESSION}`])
  expect(moves).toEqual([
    {
      from: { agent: 'claude', model: 'opus', effort: 'high' },
      to: { agent: 'claude', model: 'sonnet' }
    }
  ])
  await eventually(() =>
    expect(rig!.dispatch.mock.calls.at(-1)?.[0]).toMatchObject({
      executionOptions: { model: 'sonnet' }
    })
  )
  // Kept on the chat, so its next move starts after sonnet instead of trying it again.
  expect(rig!.store.getRecord(SESSION)?.options).toEqual({ model: 'sonnet' })
})

it('leaves a chat with no fallback agent waiting for its reset', async () => {
  const { host, store, journal } = await limitedChat(
    (journal, fence) => appendUsageLimitedTurn(journal, { fence, resetsAt: RESET }),
    []
  )
  await host.usageLimitContinue.tick()
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
  expect(await journal.reads.pendingSubmissions()).toEqual([])
})

it.each([
  ['an ordinary provider error', agentSessionFailureFact('providerRejected', {})],
  ['a sign-in failure', agentSessionFailureFact('notSignedIn', {})]
] as const)('never moves a chat on %s', async (_name, failure) => {
  const { host, store, journal, events } = await limitedChat((journal, fence) =>
    appendFailedTurn(journal, { fence, name: 'failed' }, failure)
  )
  await host.usageLimitContinue.tick()
  expect(events).toEqual([])
  expect(store.getRecord(SESSION)?.provider).toBe('claude')
  expect(await journal.reads.pendingSubmissions()).toEqual([])
})

/** A person's message opens the turn that then hits its limit. */
async function limitedPersonTurn(send: Parameters<QueuedMessageTestRig['workingSend']>[0]) {
  const chat = await limitedChat(async () => {})
  const id = await rig!.workingSend(send)
  await rig!.settleAccepted(id, 'user-item-1')
  const accepted = await chat.journal.reads.submission(id)
  await appendUsageLimitedTurn(chat.journal, {
    fence: chat.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET,
    userItemId: accepted!.providerItemId!
  })
  return chat
}

it.each([
  ['another agent', { agent: 'codex' }, 'codex'],
  [
    'the same agent with its own model',
    { agent: 'claude', options: { model: 'claude-opus-4-1' } },
    'claude'
  ]
] as const)(
  'leaves a turn whose message picked %s to wait for its reset',
  async (_name, targetSelection, provider) => {
    const { host, store, journal, events } = await limitedPersonTurn({ targetSelection })
    expect(await journal.reads.usageLimitCut()).toMatchObject({ explicitPick: true })
    await host.usageLimitContinue.tick()
    expect(events).toEqual([])
    expect(store.getRecord(SESSION)?.provider).toBe(provider)
  }
)

it('moves a person’s turn whose target only pinned the agent the chat runs', async () => {
  const { host, journal, events } = await limitedPersonTurn({
    targetSelection: { agent: 'claude' }
  })
  expect(await journal.reads.usageLimitCut()).not.toHaveProperty('explicitPick')
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`, `sent ${SESSION}`])
})

it('moves a person’s turn that carried only the chat’s own model', async () => {
  const { host, journal, events } = await limitedPersonTurn({
    carried: { model: 'claude-opus-4-1' }
  })
  expect(await journal.reads.usageLimitCut()).not.toHaveProperty('explicitPick')
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`, `sent ${SESSION}`])
})

it('continues on a model the person picked after the limit, and moves only once that one is limited', async () => {
  let now = NOW
  const { host, store, journal, events } = await limitedChat(
    async (journal, fence) => {
      await rig!.store.replaceSessionOptions({
        sessionId: SESSION,
        fence,
        options: { model: 'opus' },
        now: NOW
      })
      await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
    },
    ['codex'],
    { now: () => now }
  )
  now += 5_000
  await pickComposerModel(rig!, SESSION, 'sonnet', now)
  expect(events).toEqual([])
  const [continued] = await journal.reads.pendingSubmissions()
  expect(continued).toMatchObject({ origin: 'host' })
  await eventually(() =>
    expect(rig!.dispatch.mock.calls.at(-1)?.[0]).toMatchObject({
      executionOptions: { model: 'sonnet' }
    })
  )

  now += 5_000
  await rig!.settleAccepted(continued!.clientMessageId, 'limited-again')
  await appendUsageLimitedTurn(journal, {
    fence: store.getRecord(SESSION)!.lease.runtimeFence,
    name: 'limited-again',
    at: now,
    resetsAt: RESET,
    userItemId: agentJournalSubmissionKey(continued!.clientMessageId)
  })
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`, `sent ${SESSION}`])
})

it('leaves a turn whose queued message picked another agent to wait for its reset', async () => {
  const chat = await limitedChat(async () => {})
  const fence = chat.store.getRecord(SESSION)!.lease.runtimeFence
  const workingTurn = (state: 'running' | 'completed') =>
    chat.journal.appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'working-turn', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'working-turn',
        startedAt: NOW,
        userItemId: 'user-item-1',
        ...(state === 'running' ? { state } : { state, completedAt: NOW })
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  const working = await rig!.workingSend()
  await rig!.settleAccepted(working, 'user-item-1')
  await workingTurn('running')
  const queued = await rig!.send('continue on Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex' }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error(`expected the pick to queue, got ${JSON.stringify(queued)}`)
  }
  await workingTurn('completed')
  await eventually(() => expect(chat.store.getRecord(SESSION)?.provider).toBe('codex'))
  const handed = await rig!.handoffId(queued.value.queued.messageId)
  await rig!.settleAccepted(handed, 'user-item-2')
  await appendUsageLimitedTurn(chat.journal, {
    fence: chat.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET,
    userItemId: (await chat.journal.reads.submission(handed))!.providerItemId!
  })
  expect(await chat.journal.reads.usageLimitCut()).toMatchObject({ explicitPick: true })
  await chat.host.usageLimitContinue.tick()
  expect(chat.events).toEqual([])
})

it('hands mail queued behind the limited turn to the fallback agent after its move', async () => {
  const { host, store, journal } = await limitedChat((journal, fence) =>
    appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  )
  const mail = await rig!.send('take this handoff', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('expected the mail to queue behind the limited turn')
  }
  const card = mail.value.queued.messageId
  await host.usageLimitContinue.tick()
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  const [move] = await journal.reads.pendingSubmissions()
  expect(await rig!.handoff(card)).toBeUndefined()
  await rig!.settleAccepted(move!.clientMessageId, 'moved')
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: 'moved-turn', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'moved-turn',
      userItemId: agentJournalSubmissionKey(move!.clientMessageId),
      state: 'completed',
      outcome: 'success',
      startedAt: NOW,
      completedAt: NOW
    },
    { fence: store.getRecord(SESSION)!.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await eventually(async () => expect((await rig!.handoff(card))?.handedOverAt).toBeDefined())
  expect(store.getRecord(SESSION)?.provider).toBe('codex')
})
