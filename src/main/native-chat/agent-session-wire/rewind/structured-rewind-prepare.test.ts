import { describe, expect, it } from 'vitest'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { AgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { recordingStructuredAgentSessionLogger } from '../host/testing/structured-agent-session-logger.test-fixture'
import { recordPreparedStructuredRewind } from './structured-rewind-prepare'

const fork: AgentSessionRewindFork = {
  sessionId: '/pi/sessions/fork.jsonl',
  sourceSessionId: '/pi/sessions/source.jsonl',
  replacesSessionId: '/pi/sessions/source.jsonl',
  materialized: true
}

function prepare(failAt: 'rewind-target' | 'save' | null, forked: boolean) {
  const fail = (at: typeof failAt) => {
    if (failAt === at) {
      throw new Error(`${at} failed`)
    }
  }
  const journal = {
    reads: {
      rewindTarget: async () => {
        fail('rewind-target')
        return { floor: null }
      },
      input: async () => ({ submission: undefined }),
      historyOrigin: async () => null
    }
  } as unknown as AgentSessionJournal
  const saved: unknown[] = []
  const store = {
    updateRecord: async (_sessionId: string, update: unknown) => {
      fail('save')
      saved.push(update)
    }
  } as unknown as AgentSessionRecordStore
  let stops = 0
  const run = recordPreparedStructuredRewind({
    store,
    journal,
    logger: recordingStructuredAgentSessionLogger().logger,
    sessionId: 'chat',
    fence: 1,
    record: {},
    rewind: { operationId: 'op', callerKey: 'caller', itemId: 'item', expectedEpoch: 'epoch' },
    fork: forked ? fork : undefined,
    revert: undefined,
    stopForkedAgent: async () => {
      stops++
    }
  })
  return { run, stops: () => stops, saved }
}

describe('recordPreparedStructuredRewind', () => {
  it.each(['rewind-target', 'save'] as const)(
    'stops the agent on its unrecorded fork when the %s step fails',
    async (failAt) => {
      const prepared = prepare(failAt, true)
      await expect(prepared.run).rejects.toThrow(`${failAt} failed`)
      expect(prepared.stops()).toBe(1)
      expect(prepared.saved).toEqual([])
    }
  )

  it('leaves the agent alone when nothing was forked', async () => {
    const prepared = prepare('rewind-target', false)
    await expect(prepared.run).rejects.toThrow('rewind-target failed')
    expect(prepared.stops()).toBe(0)
  })

  it('saves the prepared fork without stopping the agent', async () => {
    const prepared = prepare(null, true)
    await expect(prepared.run).resolves.toMatchObject({
      prepared: { phase: 'prepared', providerItemId: 'item', providerFork: fork },
      contextFloor: null
    })
    expect(prepared.stops()).toBe(0)
    expect(prepared.saved).toHaveLength(1)
  })
})
