import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import type { EnrichedAgentHookEventPayload } from '../../server-types'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: vi.fn() }))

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

  it('drops a mark made against a row this desktop never stored', () => {
    const server = new AgentHookServer()
    const enriched: EnrichedAgentHookEventPayload[] = []
    server.subscribeEnrichedStatus((row) => enriched.push(row))

    server.ingestRemote(relayRow({ hookEventName: 'PreToolUse' }), 'conn-1')
    server.ingestRemote(
      {
        ...relayRow({ turnCompletionOnly: true }, 2_000),
        payload: {
          state: 'working',
          prompt: 'watch the build',
          agentType: 'claude',
          mainAgent: { state: 'done', stateStartedAt: 2_000 },
          turnCompletedAt: 2_000
        }
      },
      'conn-1'
    )

    expect(enriched.at(-1)?.payload.mainAgent?.state).toBe('done')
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

describe('a held turn end released on this desktop', () => {
  let server: AgentHookServer
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    server = new AgentHookServer()
    await server.start({ env: 'production' })
  })
  afterEach(() => {
    server.stop()
    vi.useRealTimers()
  })

  it('is marked stamp-only when its prompt event never comes', async () => {
    const shell = { id: 'b8rs2wmxg', type: 'shell', status: 'running', command: 'sleep 15' }
    const hook = async (payload: Record<string, unknown>) =>
      expect((await postHookEvent(server, buildBody({ session_id: 's', ...payload }))).status).toBe(
        204
      )
    await hook({
      hook_event_name: 'UserPromptSubmit',
      prompt_id: '0b6f1a52-2f43-4f0e-9d55-0c9f6a1e2b31',
      prompt: 'watch'
    })
    await hook({
      hook_event_name: 'PostToolUse',
      prompt_id: '0b6f1a52-2f43-4f0e-9d55-0c9f6a1e2b31',
      tool_name: 'Bash',
      tool_input: { command: shell.command, run_in_background: true },
      tool_response: { backgroundTaskId: shell.id }
    })
    await hook({
      hook_event_name: 'Stop',
      prompt_id: '0b6f1a52-2f43-4f0e-9d55-0c9f6a1e2b31',
      background_tasks: [shell]
    })
    await hook({
      hook_event_name: 'Stop',
      prompt_id: '7c2e9d14-81a0-4b6b-a3c5-5e0d2f9b4a77',
      background_tasks: [shell]
    })
    const enriched: EnrichedAgentHookEventPayload[] = []
    server.subscribeEnrichedStatus((row) => enriched.push(row))

    await vi.advanceTimersByTimeAsync(5_000)

    expect(enriched).toHaveLength(1)
    expect(enriched[0].turnCompletionOnly).toBe(true)
    expect(typeof enriched[0].payload.turnCompletedAt).toBe('number')
  })
})
