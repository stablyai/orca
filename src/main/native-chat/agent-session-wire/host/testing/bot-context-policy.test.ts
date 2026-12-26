import { expect, it, vi } from 'vitest'
import { decideBotContext, readBotContextPolicies } from '../../recovery/bot-context-policy'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE as thread } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as now,
  HOST_TEST_SESSION as id
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const answer = {
  answers: {
    continuity: { noul: 0 },
    dependency: { noul: 0 },
    independent: { noul: 1 },
    clutter: { noul: 1 },
    compact: { noul: 0 }
  }
}

it('protects personal input and refuses incomplete decisions even when the judge favors clearing', () => {
  const config = readBotContextPolicies(
    JSON.stringify({
      bot: { mode: 'auto', workflow: 'Resource probes', statelessAutomationIds: ['probe'] }
    })
  ).bot!
  const facts = {
    quiet: true,
    pressure: 80,
    personalInput: true,
    run: {
      runId: 'run',
      trigger: 'scheduled' as const,
      instructionsLength: 0,
      automation: {
        id: 'probe',
        name: 'Probe',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: '',
        workspaceId: null
      }
    }
  }
  expect(decideBotContext(config, facts, answer)).toBe('keep')
  const compact = { ...answer.answers, compact: { noul: 1 } }
  expect(decideBotContext(config, facts, { answers: compact })).toBe('compact')
  expect(
    decideBotContext(
      config,
      { ...facts, personalInput: false },
      { answers: { ...compact, dependency: null } }
    )
  ).toBe('keep')
  expect(
    decideBotContext({ ...config, mode: 'compact' }, { ...facts, personalInput: false }, answer)
  ).toBe('keep')
})

it('clears only the quiet automation that was evaluated, never a newer journal revision', async () => {
  vi.stubEnv(
    'ORCA_BOT_CONTEXT_POLICIES',
    JSON.stringify({
      bot: {
        mode: 'auto',
        limitTokens: 250000,
        workflow: 'Independent probes',
        statelessAutomationIds: ['probe']
      }
    })
  )
  vi.stubEnv('TYPESAFE_API_KEY', 'fixture')
  const first = Promise.withResolvers<Response>()
  const requests: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(String(init.body))
    return requests.length === 1 ? first.promise : Response.json(answer)
  })
  const rig = await createQueuedMessageTestRig({
    hostDeps: { ownerHomeBotId: () => 'bot', isBotHome: () => true }
  })
  try {
    const { host, store } = rig
    const { journal } = await host.conversation(id)
    const fence = store.getRecord(id)!.lease.runtimeFence
    const publish = async () => {
      const { clientDelivery } = host.collaboratorsForTests()
      clientDelivery.publishJournal(id, journal)
      await clientDelivery.drainStatusWrites()
    }
    const identity = (clientMessageId: string) => ({ provider: 'orca' as const, clientMessageId })
    const finish = async (turnId: string, usedTokens: number) => {
      const user = identity(`${turnId}-user`)
      const turn = identity(turnId)
      const userItemId = agentJournalItemKey(user)
      await journal.appendItem(
        user,
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'private instructions' }],
          origin: 'automation-run',
          automationRun: {
            runId: turnId,
            trigger: 'scheduled',
            instructionsLength: 20,
            automation: {
              id: 'probe',
              name: 'private name',
              enabled: true,
              nextRunAt: 0,
              updatedAt: 0,
              dtstart: 0,
              rrule: '',
              workspaceId: null
            }
          }
        },
        { fence, turnScope: thread }
      )
      const body = { kind: 'turn' as const, turnId, userItemId, startedAt: now }
      await journal.appendItem(turn, { ...body, state: 'running' }, { fence, turnScope: thread })
      await publish()
      await journal.appendItem(
        identity(`${turnId}-answer`),
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'NO_REPLY' }] },
        { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
      )
      await journal.appendItem(
        turn,
        {
          ...body,
          state: 'completed',
          outcome: 'success',
          completedAt: now + 1,
          contextUsage: {
            used: {
              kind: 'report',
              usedTokens,
              windowTokens: 475000,
              percentage: 40,
              categories: [],
              model: 'test',
              capturedAt: now
            }
          }
        },
        { fence, turnScope: thread }
      )
      await publish()
    }
    await finish('first', 175000)
    await eventually(() => expect(requests).toHaveLength(1))
    expect(requests[0]).not.toContain('private')
    await journal.appendItem(
      identity('arrival'),
      { kind: 'status', text: 'new information' },
      { fence, turnScope: thread }
    )
    first.resolve(Response.json(answer))
    await new Promise<void>((resolve) => setImmediate(resolve))
    await host.serialize(id, async () =>
      expect(store.getRecord(id)?.providerContextBoundary).toBeUndefined()
    )
    await finish('second', 205000)
    await eventually(() => expect(store.getRecord(id)?.providerContextBoundary).toBeDefined())
    expect(requests).toHaveLength(2)
    expect(store.getRecord(id)?.conversationCommand?.callerKey).toBe('trusted-local:bot-context')
  } finally {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rig.dispose()
  }
})
