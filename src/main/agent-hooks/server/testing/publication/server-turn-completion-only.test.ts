import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from '../../agent-hook-server'
import type { EnrichedAgentHookEventPayload } from '../../server-types'
import { buildBody, GOOD_PANE, OLD_PANE, PANE, postHookEvent } from '../server.test-fixtures'
import { AgentHookResultRetryScheduler } from '../../../../../wsl-guest/agent-hooks/results/agent-hook-result-retry-scheduler'
import {
  admitLegacyAgentStatus,
  createHookListenerState
} from '../../../../../shared/agent-hook-listener/listener-state'
import { AGENT_STATUS_2A_CURRENT_PRODUCER_MODE } from '../../../../../shared/agent-status/transport/agent-status-legacy-adapter'
import { normalizeHookPayload } from '../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'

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

  it('cancels held-end expiry timers when panes clear while keeping surviving panes armed', async () => {
    const shell = { id: 'b8rs2wmxg', type: 'shell', status: 'running', command: 'sleep 15' }
    const hook = async (paneKey: string, tabId: string, payload: Record<string, unknown>) =>
      expect(
        (
          await postHookEvent(
            server,
            buildBody({ session_id: 's', ...payload }, { paneKey, tabId })
          )
        ).status
      ).toBe(204)

    for (const [paneKey, tabId] of [
      [OLD_PANE, 'tab-old'],
      [GOOD_PANE, 'tab-good']
    ]) {
      await hook(paneKey, tabId, {
        hook_event_name: 'Stop',
        prompt_id: '7c2e9d14-81a0-4b6b-a3c5-5e0d2f9b4a77',
        background_tasks: [shell]
      })
    }
    const timersBeforeClear = vi.getTimerCount()
    server.clearPaneState(OLD_PANE)
    expect(vi.getTimerCount()).toBeLessThan(timersBeforeClear)

    const enriched: EnrichedAgentHookEventPayload[] = []
    server.subscribeEnrichedStatus((row) => enriched.push(row))

    await vi.advanceTimersByTimeAsync(5_000)

    expect(enriched.map((row) => row.paneKey)).toEqual([GOOD_PANE])
    expect(enriched[0].turnCompletionOnly).toBe(true)
    expect(typeof enriched[0].payload.turnCompletedAt).toBe('number')
  })

  it('cancels relay held-end expiry timers on clearTranscriptPoll for cleared panes at scale', () => {
    const state = createHookListenerState()
    const applied: string[] = []
    const scheduler = new AgentHookResultRetryScheduler({
      state,
      env: 'production',
      isListening: () => true,
      applyEvent: (event) => {
        applied.push(event.paneKey)
        return event
      }
    })
    const shell = { id: 'b8rs2wmxg', type: 'shell', status: 'running', command: 'sleep 15' }
    const panes = Array.from({ length: 100 }, (_, i) =>
      makePaneKey(`tab-${i}`, `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`)
    )
    for (const paneKey of panes) {
      const event = normalizeHookPayload(
        state,
        'claude',
        {
          paneKey,
          payload: {
            session_id: 's',
            hook_event_name: 'Stop',
            prompt_id: '7c2e9d14-81a0-4b6b-a3c5-5e0d2f9b4a77',
            background_tasks: [shell]
          }
        },
        'production',
        { isReplay: false }
      )
      expect(event).not.toBeNull()
      expect(
        admitLegacyAgentStatus(
          state,
          'main-status-update',
          event!,
          AGENT_STATUS_2A_CURRENT_PRODUCER_MODE
        )
      ).toBe(true)
      scheduler.armClaudeOwedNotificationExpiry('claude', paneKey)
    }
    expect(vi.getTimerCount()).toBe(100)
    for (const paneKey of panes.slice(0, 99)) {
      scheduler.clearTranscriptPoll(paneKey)
    }
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(5_000)
    expect(applied).toEqual([panes[99]])
    scheduler.clearAll()
  })
})
