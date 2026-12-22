import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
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
  fallbackAgents: readonly ('codex' | 'gemini' | UsageLimitFallbackEntry)[] = ['codex']
) {
  const events: string[] = []
  const usageLimitProviderFallback: StructuredAgentSessionHostDeps['usageLimitProviderFallback'] = {
    candidates: () =>
      fallbackAgents.map((step) => (typeof step === 'string' ? { agent: step } : step)),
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
  await fail(journal, store.getRecord(SESSION)!.lease.runtimeFence)
  return { host, store, journal, events }
}

it('continues a usage-limited chat on its next fallback agent before the limit resets', async () => {
  const { host, store, journal, events } = await limitedChat((journal, fence) =>
    appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  )
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`])
  await eventually(() => expect(store.getRecord(SESSION)?.provider).toBe('codex'))
  expect(store.getRecord(SESSION)?.sessionId).toBe(SESSION)
  expect((await journal.reads.pendingSubmissions()).map(({ origin }) => origin)).toEqual(['host'])
  await host.usageLimitContinue.tick()
  expect((await journal.reads.pendingSubmissions()).length).toBeLessThanOrEqual(1)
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

it('moves a chat onto another model of its own agent', async () => {
  const { host, store, events } = await limitedChat(
    (journal, fence) => appendUsageLimitedTurn(journal, { fence, resetsAt: RESET }),
    [{ agent: 'claude', model: 'sonnet' }]
  )
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} claude`])
  await eventually(() =>
    expect(store.getRecord(SESSION)?.options).toMatchObject({ model: 'sonnet' })
  )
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
  expect(events).toEqual([`begin ${SESSION} codex`])
})

it('moves a person’s turn that carried only the chat’s own model', async () => {
  const { host, journal, events } = await limitedPersonTurn({
    carried: { model: 'claude-opus-4-1' }
  })
  expect(await journal.reads.usageLimitCut()).not.toHaveProperty('explicitPick')
  await host.usageLimitContinue.tick()
  expect(events).toEqual([`begin ${SESSION} codex`])
})
