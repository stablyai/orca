import { describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { restoreRejectedGjcSendModel } from './structured-agent-session-rejected-model'

function record(model: string, fence = 7): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper reads only options and lease fields.
  return {
    sessionId: 's',
    options: { model },
    lease: { runtimeFence: fence, claimStatus: 'live' }
  } as never as AgentSessionRecord
}

function storeFor(initial: AgentSessionRecord, beforeCheck?: () => void) {
  let current = initial
  const updates: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub implements only the two store methods the helper reads.
  const store = {
    getRecord: () => current,
    updateRecord: async (_id: string, update: unknown, check?: () => void) => {
      beforeCheck?.()
      check?.()
      updates.push(update)
      if (
        typeof update === 'object' &&
        update !== null &&
        'kind' in update &&
        update.kind === 'pick-option' &&
        'args' in update &&
        typeof update.args === 'object' &&
        update.args !== null &&
        'value' in update.args &&
        typeof update.args.value === 'string'
      ) {
        current = { ...current, options: { ...current.options, model: update.args.value } }
      }
      return current
    }
  } as never as Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>
  return { store, updates, current: () => current }
}

describe('restoreRejectedGjcSendModel', () => {
  it('restores the confirmed model after a deferred GJC rejection', async () => {
    const fixture = storeFor(record('openai/rejected'))
    await expect(
      restoreRejectedGjcSendModel(fixture.store, {
        sessionId: 's',
        fence: 7,
        rejected: 'openai/rejected',
        previous: 'openai/previous',
        now: () => 12
      })
    ).resolves.toBe(true)
    expect(fixture.current().options?.model).toBe('openai/previous')
    expect(fixture.updates).toHaveLength(1)
  })

  it('skips restoration when a newer pick is queued ahead of the restore commit', async () => {
    const queued = storeFor(record('openai/rejected'), () => {
      queuedNewer()
    })
    const queuedNewer = () => {
      // Simulate a pick committed just before the queued restore's check runs.
      const replacement = record('openai/newer')
      Object.assign(queued.current(), replacement)
    }
    await expect(
      restoreRejectedGjcSendModel(queued.store, {
        sessionId: 's',
        fence: 7,
        rejected: 'openai/rejected',
        previous: 'openai/previous',
        now: () => 12
      })
    ).resolves.toBe(false)
    expect(queued.updates).toHaveLength(0)
  })

  it('skips restoration when a newer pick changed the saved model or the fence moved', async () => {
    const newer = storeFor(record('openai/newer'))
    await expect(
      restoreRejectedGjcSendModel(newer.store, {
        sessionId: 's',
        fence: 7,
        rejected: 'openai/rejected',
        previous: 'openai/previous',
        now: () => 12
      })
    ).resolves.toBe(false)
    expect(newer.updates).toHaveLength(0)
    const moved = storeFor(record('openai/rejected', 8))
    await expect(
      restoreRejectedGjcSendModel(moved.store, {
        sessionId: 's',
        fence: 7,
        rejected: 'openai/rejected',
        previous: 'openai/previous',
        now: () => 12
      })
    ).resolves.toBe(false)
    expect(moved.updates).toHaveLength(0)
  })
})
