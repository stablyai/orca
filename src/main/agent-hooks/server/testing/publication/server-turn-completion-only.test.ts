import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import type { EnrichedAgentHookEventPayload } from '../../server-types'
import { PANE } from '../server.test-fixtures'

beforeEach(() => {
  _internals.resetCachesForTests()
})

function relayRow(fields: Record<string, unknown>, turnCompletedAt?: number) {
  return {
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    source: 'claude',
    ...fields,
    payload: {
      state: 'working',
      prompt: 'watch the build',
      agentType: 'claude',
      ...(turnCompletedAt === undefined ? {} : { turnCompletedAt })
    }
  }
}

describe('a relay restatement that only stamps the turn complete', () => {
  it('reaches listeners marked once and never stays on the stored row', () => {
    const server = new AgentHookServer()
    const enriched: EnrichedAgentHookEventPayload[] = []
    const mutations = vi.fn()
    server.subscribeEnrichedStatus((row) => enriched.push(row))
    server.subscribeStatusRowMutations(mutations)

    server.ingestRemote(relayRow({ hookEventName: 'PreToolUse' }), 'conn-1')
    server.ingestRemote(relayRow({ turnCompletionOnly: true }, 2_000), 'conn-1')

    expect(enriched.at(-1)).toMatchObject({
      turnCompletionOnly: true,
      payload: { turnCompletedAt: 2_000 }
    })
    expect(mutations).toHaveBeenLastCalledWith(
      expect.objectContaining({ turnCompletionOnly: true })
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.not.objectContaining({ turnCompletionOnly: true })
    ])

    server.ingestRemote(relayRow({ hookEventName: 'PreToolUse' }, 2_000), 'conn-1')
    expect(enriched.at(-1)?.turnCompletionOnly).toBeUndefined()
  })

  it('treats the same stamp from a relay that sends no mark as an ordinary change', () => {
    const server = new AgentHookServer()
    const enriched: EnrichedAgentHookEventPayload[] = []
    server.subscribeEnrichedStatus((row) => enriched.push(row))

    server.ingestRemote(relayRow({ hookEventName: 'PreToolUse' }), 'conn-1')
    server.ingestRemote(relayRow({}, 2_000), 'conn-1')

    expect(enriched.at(-1)).toMatchObject({ payload: { turnCompletedAt: 2_000 } })
    expect(enriched.at(-1)?.turnCompletionOnly).toBeUndefined()
  })

  it('ignores a malformed or replayed mark', () => {
    const server = new AgentHookServer()
    const enriched: EnrichedAgentHookEventPayload[] = []
    server.subscribeEnrichedStatus((row) => enriched.push(row))

    server.ingestRemote(relayRow({ hookEventName: 'PreToolUse' }), 'conn-1')
    server.ingestRemote(relayRow({ turnCompletionOnly: 'yes' }, 2_000), 'conn-1')
    expect(enriched.at(-1)?.turnCompletionOnly).toBeUndefined()

    server.ingestRemote(relayRow({ turnCompletionOnly: true, isReplay: true }, 3_000), 'conn-1')
    expect(enriched.at(-1)?.turnCompletionOnly).toBeUndefined()
  })
})
