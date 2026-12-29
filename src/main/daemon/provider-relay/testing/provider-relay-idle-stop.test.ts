import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelayIdleStop } from '../provider-relay-idle-stop'
import type { ProviderDetachedJobs } from '../../../provider-process/provider-detached-jobs'
import { readProviderRelayDetachPolicy } from '../provider-relay-detach-policy'
import { CODEX_RELAY_WORK_MARKERS } from '../../../codex/app-server/codex-app-server-relay'
import { CLAUDE_RELAY_WORK_MARKERS } from '../../../claude/relay/claude-relay-markers'
import { ProviderRelayWorkReader } from '../provider-relay-work-markers'

const IDLE_MS = 30 * 60_000
const T = 'thread-1'

function policy(open?: Record<string, string[][]>, markers = CODEX_RELAY_WORK_MARKERS.markers) {
  const read = readProviderRelayDetachPolicy({
    idleStopMs: IDLE_MS,
    markers,
    ...(open ? { open } : {})
  })
  if (!read) {
    throw new Error('policy refused')
  }
  return read
}

const turn = (method: string, threadId = T) => JSON.stringify({ method, params: { threadId } })
const command = (method: string, status: string) =>
  JSON.stringify({
    method,
    params: { threadId: T, item: { type: 'commandExecution', id: 'cmd-1', status } }
  })

function rig(markers = CODEX_RELAY_WORK_MARKERS.markers) {
  const state: {
    attached: boolean
    pending: number
    unacked: string[] | null
    jobs: ProviderDetachedJobs
  } = {
    attached: true,
    jobs: 'none',
    pending: 0,
    unacked: []
  }
  const stop = vi.fn()
  const idle = new ProviderRelayIdleStop({
    attached: () => state.attached,
    live: () => true,
    pendingCount: () => state.pending,
    unacked: () => state.unacked?.map((line, i) => ({ seq: i + 1, line })) ?? null,
    detachedJobs: async () => state.jobs,
    stop
  })
  idle.configure(policy(undefined, markers))
  const line = (text: string) => {
    if (state.attached) {
      state.unacked?.push(text)
    }
    idle.observeAgentLine(text)
  }
  const detach = (open?: Record<string, string[][]>) => {
    state.attached = false
    idle.arm(policy(open, markers))
  }
  return { idle, state, stop, line, detach }
}

describe('provider relay idle stop', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is idle exactly when no turn, approval or agent-reported background command is open', async () => {
    const r = rig()
    r.detach({ turn: [[T]], command: [] })
    r.line(command('item/started', 'inProgress'))
    r.line(turn('turn/started', 'child-thread'))
    r.line(turn('turn/completed'))
    r.line(turn('turn/completed', 'child-thread'))
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    // The command outlived its turn: a background shell or dev server keeps the agent.
    expect(r.stop).not.toHaveBeenCalled()
    r.line(command('item/completed', 'completed'))
    r.state.pending = 1
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(r.stop).not.toHaveBeenCalled()
    // Detached, only the agent's own line can settle a request; the busy check waits for it.
    r.state.pending = 0
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(r.stop).not.toHaveBeenCalled()
    r.line(JSON.stringify({ method: 'serverRequest/resolved', params: { requestId: 1 } }))
    await vi.advanceTimersByTimeAsync(IDLE_MS + 1_000)
    expect(r.stop).toHaveBeenCalledTimes(1)
  })

  it('waits for a job the agent left running on its own, and never stops one attached meanwhile', async () => {
    const r = rig()
    r.state.jobs = 'running'
    r.detach({ turn: [], command: [] })
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(r.stop).not.toHaveBeenCalled()
    r.state.jobs = 'none'
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(r.stop).toHaveBeenCalledTimes(1)

    const taken = rig()
    taken.detach({ turn: [], command: [] })
    vi.advanceTimersByTime(IDLE_MS)
    taken.idle.disarm()
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(taken.stop).not.toHaveBeenCalled()
  })

  it('counts lines the app had not acked at detach, and never stops without an open set', async () => {
    const late = rig()
    late.line(turn('turn/started'))
    late.detach({ turn: [], command: [] })
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(late.stop).not.toHaveBeenCalled()

    const journaled = rig()
    journaled.line(turn('turn/started'))
    journaled.line(turn('turn/completed'))
    journaled.state.unacked = []
    journaled.detach({ turn: [], command: [] })
    await vi.advanceTimersByTimeAsync(IDLE_MS + 1_000)
    expect(journaled.stop).toHaveBeenCalledTimes(1)

    const spilled = rig()
    spilled.state.unacked = null
    spilled.detach({ turn: [], command: [] })
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(spilled.stop).not.toHaveBeenCalled()

    const dropped = rig()
    dropped.detach()
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(dropped.stop).not.toHaveBeenCalled()
  })

  it('names a background command that ended while detached, once only, so the next app settles it', () => {
    const r = rig()
    r.detach({ turn: [], command: [[T, 'cmd-1']] })
    r.line(command('item/completed', 'completed'))
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork()).toEqual({
      openWork: { turn: [], command: [] },
      endedWork: { command: [[T, 'cmd-1']] },
      openWorkTracked: true
    })
    // That app restated and settled it; its own detach and the attach after list nothing ended.
    r.detach({ turn: [], command: [] })
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork().endedWork).toBeUndefined()

    // An app killed after it was handed an end (its stream dropped, so nothing was tracked) may
    // have acked that end: the next app is never told to restate it.
    r.detach({ turn: [], command: [[T, 'cmd-1']] })
    r.line(command('item/completed', 'completed'))
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork().endedWork).toEqual({ command: [[T, 'cmd-1']] })
    r.state.attached = false
    r.idle.arm(null)
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork().endedWork).toBeUndefined()
  })

  it('an app killed after it saw handed work end never leaves the next app that work open', async () => {
    const r = rig()
    r.detach({ turn: [], command: [[T, 'cmd-1']] })
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork()).toEqual({
      openWork: { turn: [], command: [[T, 'cmd-1']] },
      openWorkTracked: true
    })
    // The attached app sees the command end and acks it, then is killed: its stream just drops.
    r.line(command('item/completed', 'completed'))
    r.state.attached = false
    r.idle.arm(null)
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork()).toEqual({ openWork: {} })
    // The next app's own detach then names nothing open, so the idle stop runs.
    r.detach({ turn: [], command: [] })
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    expect(r.stop).toHaveBeenCalledOnce()
  })

  it('settles a detached Claude turn on a container-first result frame without session_state_changed idle', () => {
    const r = rig(CLAUDE_RELAY_WORK_MARKERS.markers)
    const resultFrame = JSON.stringify({
      duration_api_ms: 6803,
      stop_reason: 'end_turn',
      session_id: 'session-1',
      usage: { input_tokens: 6, output_tokens: 173 },
      permission_denials: [],
      subtype: 'success',
      type: 'result'
    })
    // Background task still open: Claude emits `result` without `session_state_changed: idle`.
    r.detach({ turn: [['session-1']], task: [['task-1']] })
    r.line(resultFrame)
    r.state.attached = true
    r.idle.disarm()
    expect(r.idle.carriedWork()).toEqual({
      openWork: { turn: [], task: [['task-1']] },
      endedWork: { turn: [['session-1']] },
      openWorkTracked: true
    })

    // With no task open, a nested result-shaped payload leaves work busy, while the top-level
    // container-first `result` settles `finished` (letting idle-stop or the unread cap act).
    r.detach({ turn: [['session-1']], task: [] })
    r.line(
      JSON.stringify({
        usage: { type: 'result', session_id: 'session-1' },
        session_id: 'session-1'
      })
    )
    expect(r.idle.finished).toBe(false)
    r.line(resultFrame)
    expect(r.idle.finished).toBe(true)
  })

  it('reads work markers when object or array containers precede type or method past the prefix limit', () => {
    const claude = new ProviderRelayWorkReader(CLAUDE_RELAY_WORK_MARKERS.markers)
    const codex = new ProviderRelayWorkReader(CODEX_RELAY_WORK_MARKERS.markers)

    expect(
      claude.read(
        JSON.stringify({
          permission_denials: ['x'.repeat(5_000)],
          type: 'result',
          session_id: 'session-1'
        })
      )
    ).toEqual([{ group: 'turn', effect: 'end', key: 'session-1' }])

    expect(
      codex.read(
        JSON.stringify({
          params: { threadId: T },
          method: 'turn/completed'
        })
      )
    ).toEqual([{ group: 'turn', effect: 'end', key: T }])

    expect(
      claude.read(
        JSON.stringify({
          usage: { type: 'result', session_id: 'session-1' },
          session_id: 'session-1'
        })
      )
    ).toEqual([])

    expect(
      codex.read(
        JSON.stringify({
          payload: { method: 'turn/completed', params: { threadId: T } },
          params: { threadId: T }
        })
      )
    ).toEqual([])
  })

  it('keeps a detached Claude chat busy when a queued turn starts with system/init after a result frame', async () => {
    const r = rig(CLAUDE_RELAY_WORK_MARKERS.markers)
    const result = (text: string) =>
      JSON.stringify({
        duration_api_ms: 6803,
        stop_reason: 'end_turn',
        session_id: 'session-1',
        usage: { input_tokens: 6, output_tokens: 173 },
        permission_denials: [],
        subtype: 'success',
        result: text,
        type: 'result'
      })

    // Turn 1 ends with a container-first result, then Claude starts a queued Turn 2 with
    // system/init and no new session_state_changed: running.
    r.detach({ turn: [['session-1']], task: [] })
    r.line(result('FIRST DONE'))
    r.line(
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        session_id: 'session-1',
        model: 'claude-opus-5-5[1m]'
      })
    )
    expect(r.idle.finished).toBe(false)
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(r.stop).not.toHaveBeenCalled()

    r.line(result('SECOND DONE'))
    expect(r.idle.finished).toBe(true)
  })
})
