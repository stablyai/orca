import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelayIdleStop } from '../provider-relay-idle-stop'
import type { ProviderDetachedJobs } from '../../../provider-process/provider-detached-jobs'
import { readProviderRelayDetachPolicy } from '../provider-relay-detach-policy'
import { CLAUDE_RELAY_WORK_MARKERS } from '../../../claude/relay/claude-relay-markers'
import { claudeRelayOpenWorkOf } from '../../../claude/structured/turns/claude-structured-control-actions'
import type { ClaudeDispatchWaiter } from '../../../claude/structured/claude-structured-dispatch-state'
import type { ClaudeSession } from '../../../claude/structured/claude-structured-session-state'
import { CODEX_RELAY_WORK_MARKERS } from '../../../codex/app-server/codex-app-server-relay'
import { ProviderRelayCarriedWork } from '../../../provider-relay/provider-relay-carried-work'

const IDLE_MS = 30 * 60_000
const T = 'thread-1'

function policy(open?: Record<string, string[][]>) {
  const read = readProviderRelayDetachPolicy({
    idleStopMs: IDLE_MS,
    markers: CODEX_RELAY_WORK_MARKERS.markers,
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

function rig() {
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
    askingCount: () => 0,
    awaitingStart: () => false,
    startApprovals: () => {},
    workRequests: () => {},
    unread: () => false,
    idleUnread: () => {},
    log: () => {},
    stop
  })
  idle.configure(policy())
  const line = (text: string) => {
    if (state.attached) {
      state.unacked?.push(text)
    }
    idle.observeAgentLine(text)
  }
  const detach = (open?: Record<string, string[][]>) => {
    state.attached = false
    idle.arm(policy(open))
  }
  return { idle, state, stop, line, detach }
}

function claudeOpenWork(dispatchWaiters: Partial<ClaudeDispatchWaiter>[]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claudeRelayOpenWorkOf reads only these fields.
  const session = {
    providerSessionId: 's',
    childWork: { live: new Map() },
    dispatchWaiters
  } as unknown as ClaudeSession
  return claudeRelayOpenWorkOf(new Map([['chat-1', session]]))('chat-1', false)
}

const claudePolicy = (open: Record<string, string[][]> | null) => ({
  idleStopMs: IDLE_MS,
  markers: [...CLAUDE_RELAY_WORK_MARKERS.markers],
  ...(open ? { open } : {})
})

describe('provider relay idle stop', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('ends a detached Claude turn on a result after usage and tracks the next queued turn', () => {
    const { idle, state, line } = rig()
    state.attached = false
    idle.arm({
      idleStopMs: IDLE_MS,
      markers: [...CLAUDE_RELAY_WORK_MARKERS.markers],
      open: { turn: [['s']] }
    })
    for (const start of [
      '{"type":"command_lifecycle","state":"started","session_id":"s"}',
      '{"type":"system","subtype":"init","session_id":"s"}'
    ]) {
      line('{"session_id":"s","usage":{},"type":"result"}')
      expect(idle.finished).toBe(true)
      line(start)
      expect(idle.finished).toBe(false)
    }
  })

  it.each([
    { label: 'started', commandLifecycle: 'started' as const, stops: 0 },
    { label: 'only queued', commandLifecycle: 'queued' as const, stops: 1 },
    { label: 'unconfirmed', commandLifecycle: undefined, stops: 1 }
  ])(
    'keeps a silent detached Claude for a send it started, not a refusable one ($label)',
    async ({ commandLifecycle, stops }) => {
      const { idle, state, stop } = rig()
      state.attached = false
      idle.arm(claudePolicy(claudeOpenWork([{ commandLifecycle }])))
      await vi.advanceTimersByTimeAsync(IDLE_MS + 60_000)
      expect(stop).toHaveBeenCalledTimes(stops)
    }
  )

  it('keeps a silent Claude across a second quit until its started send ends', async () => {
    const { idle, state, stop, line } = rig()
    state.attached = false
    idle.arm(claudePolicy(claudeOpenWork([{ commandLifecycle: 'started' }])))
    state.attached = true
    idle.disarm()
    // As the reopened app does: it carries the daemon's open work and merges it at its own quit.
    const carried = new ProviderRelayCarriedWork(CLAUDE_RELAY_WORK_MARKERS.markers)
    carried.take(idle.carriedWork().openWork)
    state.attached = false
    idle.arm(claudePolicy(carried.merge(claudeOpenWork([{ sentBeforeReopen: true }]))))
    await vi.advanceTimersByTimeAsync(2 * IDLE_MS)
    expect(stop).not.toHaveBeenCalled()

    line('{"type":"result","session_id":"s"}')
    await vi.advanceTimersByTimeAsync(IDLE_MS + 60_000)
    expect(stop).toHaveBeenCalledOnce()
  })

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
})
