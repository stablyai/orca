import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../shared/agent-status/contracts/agent-status-freshness'
import { toAppSshPtyId } from '../../shared/remote-runtime/ssh/ssh-pty-id'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { PANE } from '../agent-hooks/server/testing/server.test-fixtures'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createRestTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import type { ConversationBots } from './external-conversation-bots'
import type { LinkedConversation } from './external-conversation-links'
import { ConversationWorkers, conversationWorkerActivities } from './external-conversation-workers'
import type {
  ConversationWorkersHost,
  WorkerSignal,
  WorkerSurface
} from './external-conversation-worker-watches'
import { runtimeConversationWorkersHost } from './runtime-conversation-workers-host'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
} from './external-conversation-worker-timers'

type Facts = Awaited<ReturnType<ConversationWorkersHost['read']>>
type Fact = NonNullable<ReturnType<Facts['get']>>[number]

const owner = '11111111-1111-4111-8111-111111111111'
const local = {
  state: 'working',
  pendingQuestion: false,
  activity: 'working',
  paneKey: 'term:worker',
  ptyId: 'pty-1'
} satisfies Fact

function rig(entries: LinkedConversation[] = [link(owner)]) {
  const byPane = new Map(entries.map((entry) => [entry.link.paneKey, entry]))
  const facts = new Map<string, readonly Fact[]>()
  const surfaces = new Map<WorkerSurface, () => void>()
  let paused = false
  let listener: ((key: WorkerSignal) => void) | undefined
  let now = 1_000
  const bots: ConversationBots = {
    refusal: () => (paused ? 'bot_paused' : null),
    open: async () => {
      throw new Error('unused')
    },
    workLinks: async () => []
  }
  const read = vi.fn<ConversationWorkersHost['read']>(
    async (sessions) => new Map(sessions.map((id) => [id, facts.get(id) ?? []]))
  )
  const emit = vi.fn()
  const workers = new ConversationWorkers({
    workerActivities: (links) => conversationWorkerActivities({ bots, workers: { read } }, links),
    watchSurface: (key, wake) => {
      surfaces.set(key, wake)
      return () => {
        surfaces.delete(key)
      }
    },
    subscribe: (wake) => {
      listener = wake
      return () => {
        listener = undefined
      }
    },
    linkedFor: (pane) => byPane.get(pane) ?? null,
    now: () => now,
    setTimer: timer,
    emit
  })
  const stop = workers.start()
  return {
    workers,
    read,
    emit,
    surfaces,
    watch: () =>
      workers.watched(entries.map(({ link }) => ({ paneKey: link.paneKey, activeAt: now }))),
    unlink: (pane: string) => byPane.delete(pane),
    notice: (key: WorkerSignal) => listener?.(key),
    pause: () => {
      paused = true
      listener?.('bot:bot-1')
    },
    set: (fact: Fact | null, session = owner) => facts.set(session, fact ? [fact] : []),
    advance: async (ms = 0) => {
      now += ms
      await vi.advanceTimersByTimeAsync(ms)
    },
    dispose: () => {
      stop()
      workers.clear()
    }
  }
}

function timer(wake: () => void, ms: number) {
  const handle = setTimeout(wake, ms)
  return { cancel: () => clearTimeout(handle) }
}

function link(sessionId: string): LinkedConversation {
  return {
    workspace: { worktreeId: 'worktree', sshHostId: null },
    link: {
      sessionId,
      paneKey: sessionId,
      externalId: sessionId,
      source: 'slack',
      createdAt: 0,
      agent: 'codex',
      bot: { kind: 'bot', botId: 'bot-1' }
    }
  }
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }))
afterEach(() => vi.useRealTimers())

it('reconciles a missed settlement on startup and follows a new worker through wait, resume and exit', async () => {
  const r = rig()
  r.watch()
  await r.advance()
  expect(r.emit).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: 'workers', running: false })
  )
  r.set(local)
  r.notice(`session:${owner}`)
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(true)
  expect([...r.surfaces.keys()]).toEqual(['pane:term:worker', 'pty:pty-1'])

  r.set({ ...local, pendingQuestion: true })
  r.notice(`session:${owner}`)
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(false)
  r.set(local)
  r.surfaces.get('pane:term:worker')?.()
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(true)

  r.set(null)
  r.surfaces.get('pty:pty-1')?.()
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(false)
  expect(r.surfaces.size).toBe(0)
  r.set(local)
  r.notice(`session:${owner}`)
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(true)
  r.pause()
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(false)
  r.dispose()
  expect(r.surfaces.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['working', 'waiting'] as const)(
  'retries an unread %s worker after ten seconds',
  async (activity) => {
    const r = rig()
    r.set({ ...local, activity, statusExpiresAt: 2_000 })
    r.watch()
    await r.advance()
    r.set(local)
    r.read.mockRejectedValueOnce(new Error('read interrupted'))
    r.read.mockClear()
    await r.advance(1_000)
    expect(r.read).toHaveBeenCalledTimes(1)
    expect(r.workers.runningOf(owner)).toBe(activity === 'working')
    await r.advance(9_999)
    expect(r.read).toHaveBeenCalledTimes(1)
    await r.advance(1)
    expect(r.read).toHaveBeenCalledTimes(2)
    expect(r.workers.runningOf(owner)).toBe(true)
    r.dispose()
  }
)

it.each([CONVERSATION_WORKERS_MAX_RUNNING_MS, CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS])(
  'clears presence at %s ms without a polling read or settling the worker',
  async (cap) => {
    const r = rig()
    r.set({
      ...local,
      state: cap === CONVERSATION_WORKERS_MAX_RUNNING_MS ? 'working' : 'unverifiable'
    })
    r.watch()
    await r.advance()
    expect(r.workers.runningOf(owner)).toBe(true)
    r.read.mockClear()
    await r.advance(cap - 1)
    expect(r.workers.runningOf(owner)).toBe(true)
    await r.advance(1)
    expect(r.workers.runningOf(owner)).toBe(false)
    expect(r.read).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    r.dispose()
  }
)

it('rechecks only pull-only remote workers on the fallback timer and only the recovering host on reconnect', async () => {
  const r = rig([link(owner), link('ssh'), link('paired')])
  r.set({ ...local, activity: 'waiting', needsRemotePoll: false })
  r.set({ ...local, activity: 'waiting', remoteHostId: 'ssh-id', needsRemotePoll: false }, 'ssh')
  r.set(
    { ...local, activity: 'waiting', remoteHostId: 'paired-id', needsRemotePoll: true },
    'paired'
  )
  r.watch()
  await r.advance()
  r.read.mockClear()
  await r.advance(10_000)
  expect(r.read.mock.calls).toEqual([[['paired']]])

  r.set({ ...local, remoteHostId: 'ssh-id', needsRemotePoll: false }, 'ssh')
  r.notice('host:ssh-id')
  await r.advance()
  expect(r.read.mock.calls.at(-1)).toEqual([['ssh']])
  expect(r.workers.runningOf('ssh')).toBe(true)
  r.set(null, 'paired')
  await r.advance(10_000)
  r.read.mockClear()
  await r.advance(60_000)
  expect(r.read).not.toHaveBeenCalled()
  r.dispose()
})

it('shares one pending completion across overlapping requests for the same pane', async () => {
  const r = rig()
  let release = () => {}
  r.read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(new Map())
      })
  )
  const completion = r.workers.check(owner, 'turn-ended')
  await r.advance()
  for (let i = 0; i < 10_000; i++) {
    r.notice(`session:${owner}`)
    r.notice('session:unrelated')
    expect(r.workers.check(owner, 'turn-ended')).toBe(completion)
  }
  r.set(local)
  release()
  await completion
  expect(r.read.mock.calls).toEqual([[[owner]], [[owner]], [[owner]]])
  expect(r.workers.runningOf(owner)).toBe(true)
  r.dispose()
})

it('clears a running indicator when a watched link disappears during reconciliation', async () => {
  const r = rig()
  r.set(local)
  await r.workers.check(owner, 'turn-ended')
  const release = Promise.withResolvers<Facts>()
  r.read.mockReturnValueOnce(release.promise)
  r.notice(`session:${owner}`)
  await r.advance()
  r.unlink(owner)
  release.resolve(new Map([[owner, [local]]]))
  await r.advance()
  expect(r.emit).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: 'workers', running: false })
  )
  expect(r.surfaces.size).toBe(0)
  r.dispose()
})

it('publishes the final clear when the connector unlinks a running worker', async () => {
  const r = rig()
  r.set(local)
  await r.workers.check(owner, 'turn-ended')
  r.unlink(owner)
  r.workers.drop(owner)
  expect(r.emit.mock.calls.map(([event]) => event.running)).toEqual([true, false])
  expect(vi.getTimerCount()).toBe(0)
  r.dispose()
})

it('publishes the next worker state to the current Home chat thread', async () => {
  const linked = link(owner)
  const r = rig([linked])
  r.set(local)
  await r.workers.check(owner, 'turn-ended')
  linked.link.externalId = 'new-thread'
  r.set({ ...local, activity: 'waiting' })
  r.notice(`session:${owner}`)
  await r.advance()
  expect(r.emit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      conversation: { source: 'slack', externalId: 'new-thread' },
      running: false
    })
  )
  r.dispose()
})

it('rechecks status that expired during a slow paired read, with a bounded retry on failure', async () => {
  const r = rig([link(owner), link('paired')])
  r.set(local)
  r.set({ ...local, remoteHostId: 'paired-host' }, 'paired')
  r.watch()
  await r.advance()
  const released = Promise.withResolvers<void>()
  r.read.mockClear().mockImplementationOnce(async () => {
    await released.promise
    return new Map([
      [owner, [{ ...local, statusExpiresAt: 2_000 }]],
      ['paired', [{ ...local, remoteHostId: 'paired-host' }]]
    ])
  })
  r.notice(`session:${owner}`)
  r.notice('session:paired')
  await r.advance()
  expect(r.read).toHaveBeenCalledExactlyOnceWith([owner, 'paired'])
  await r.advance(3_000)
  released.resolve()
  await r.advance()
  expect(r.workers.runningOf(owner)).toBe(true)
  r.read.mockRejectedValueOnce(new Error('temporary read failure'))
  await r.advance(9_999)
  expect(r.read).toHaveBeenCalledTimes(1)
  await r.advance(1)
  expect(r.read).toHaveBeenCalledTimes(2)
  await r.advance()
  expect(r.read).toHaveBeenCalledTimes(2)
  r.set({ ...local, activity: 'waiting' })
  await r.advance(10_000)
  expect(r.read.mock.calls.at(-1)).toEqual([[owner]])
  expect(r.workers.runningOf(owner)).toBe(false)
  r.dispose()
})

it('ignores durable progress and heartbeat writes and routes reset after deletion', async () => {
  const runtime = new OrcaRuntimeService(null)
  const db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  const host = runtimeConversationWorkersHost(runtime)
  const read = vi.spyOn(host, 'read')
  const emit = vi.fn()
  const linked = link(owner)
  const workers = new ConversationWorkers({
    ...host,
    now: () => 1_000,
    setTimer: timer,
    linkedFor: () => linked,
    workerActivities: (links) => conversationWorkerActivities({ workers: host }, links),
    emit
  })
  const stop = workers.start()
  const notices: (boolean | undefined)[] = []
  const stopNotices = runtime.onClientEvent(
    (event) => {
      if (event.type === 'orchestrationSessionWorkersChanged') {
        notices.push(event.progressOnly)
      }
    },
    { consumesTerminalSideEffects: false }
  )
  try {
    const run = db.createRun({
      objective: 'run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'worker' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker-1',
      creator: {
        kind: 'session',
        orcaSessionId: createOrcaSessionId(() => owner),
        turnSource: 'connector'
      },
      maxDepth: 2
    })
    await workers.check(owner, 'turn-ended')
    expect(workers.runningOf(owner)).toBe(true)
    read.mockClear()
    notices.length = 0
    db.recordWorkerProgress({
      dispatchId: dispatch.id,
      note: 'halfway',
      at: '2026-12-01T00:00:00.000Z'
    })
    db.recordHeartbeat(dispatch.id, '2026-12-01T00:00:01.000Z')
    await vi.advanceTimersByTimeAsync(0)
    expect(read).not.toHaveBeenCalled()
    expect(notices).toEqual([true])
    db.resetTasks()
    await vi.advanceTimersByTimeAsync(0)
    expect(db.getDispatchContextById(dispatch.id)).toBeUndefined()
    expect(workers.runningOf(owner)).toBe(false)
    expect(read).toHaveBeenCalledExactlyOnceWith([owner])
  } finally {
    stopNotices()
    stop()
    workers.clear()
    db.close()
  }
})

it('reads the waiting phase for a worker stored with only a terminal handle', async () => {
  const server = new AgentHookServer()
  const handle = 'worker-handle'
  const incarnation = 'worker-incarnation'
  const runtime = new OrcaRuntimeService(null, undefined, {
    getAgentStatusSnapshotForPane: (pane) => server.getStatusSnapshotForPane(pane)
  })
  vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(PANE)
  vi.spyOn(runtime, 'getAgentStatusTerminalHandleForPaneKey').mockReturnValue(handle)
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockReturnValue(incarnation)
  const db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  try {
    const run = db.createRun({
      objective: 'run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    db.createDispatchContext({
      taskId: db.createTask({ runId: run.id, spec: 'worker' }).id,
      assigneeHandle: handle,
      creator: {
        kind: 'session',
        orcaSessionId: createOrcaSessionId(() => owner),
        turnSource: 'connector'
      },
      maxDepth: 2
    })
    server.ingestTerminalStatus({
      paneKey: PANE,
      payload: { state: 'waiting', agentType: 'codex', prompt: 'Choose an option' }
    })
    const read = await runtimeConversationWorkersHost(runtime).read([owner])
    expect(read.get(owner)).toMatchObject([
      { paneKey: PANE, state: 'working', activity: 'waiting' }
    ])
  } finally {
    server.stop()
    await vi.advanceTimersByTimeAsync(0)
    db.close()
  }
})

it('reports freshness recovery and status removal for the affected pane', () => {
  const server = new AgentHookServer()
  const runtime = new OrcaRuntimeService(null, undefined, {
    getAgentStatusSnapshotForPane: (pane) => server.getStatusSnapshotForPane(pane),
    subscribeAgentStatusPaneChanges: (pane, listener) =>
      server.subscribeStatusRowMutations(listener, pane)
  })
  const wake = vi.fn()
  const waiting = () =>
    server.ingestTerminalStatus({
      paneKey: PANE,
      payload: { state: 'waiting', agentType: 'codex', prompt: 'Choose an option' }
    })
  vi.setSystemTime(1_000)
  waiting()
  const release = runtimeConversationWorkersHost(runtime).watchSurface?.(`pane:${PANE}`, wake)
  try {
    vi.setSystemTime(2_000)
    waiting()
    expect(wake).not.toHaveBeenCalled()
    vi.setSystemTime(2_001 + AGENT_STATUS_STALE_AFTER_MS)
    waiting()
    expect(wake).toHaveBeenCalledTimes(1)
    server.transferPaneAuthority(PANE, 'tab-new:99999999-9999-4999-8999-999999999999')
    expect(wake).toHaveBeenCalledTimes(2)
  } finally {
    release?.()
    server.stop()
  }
})

it('keeps the PTY observation across unknown endings and removes it on release', async () => {
  const runtime = new OrcaRuntimeService(null)
  const wake = vi.fn()
  await runtime.onPtyExit('pty-1', -1, undefined, { hostLost: true })
  const release = runtimeConversationWorkersHost(runtime).watchSurface?.('pty:pty-1', wake)
  await runtime.onPtyExit('pty-1', -1, undefined, { hostLost: true })
  expect(runtime.getPtyLivenessVerdict('pty-1')?.status).not.toBe('exited')
  expect(wake).toHaveBeenCalledTimes(1)
  await runtime.onPtyExit('pty-1', 0)
  expect(runtime.getPtyLivenessVerdict('pty-1')?.status).toBe('exited')
  expect(wake).toHaveBeenCalledTimes(2)
  release?.()
  await runtime.onPtyExit('pty-1', 0)
  expect(wake).toHaveBeenCalledTimes(2)
})

it('observes SSH liveness when inventory finishes after reconnect', async () => {
  const runtime = new OrcaRuntimeService(null)
  const ptyId = toAppSshPtyId('host', 'worker')
  const host = runtimeConversationWorkersHost(runtime)
  let now = 1_000
  const tracked = new ConversationWorkers({
    ...host,
    now: () => now,
    setTimer: timer,
    linkedFor: () => link(owner),
    workerActivities: (links) =>
      conversationWorkerActivities(
        {
          workers: {
            read: async () =>
              new Map([
                [
                  owner,
                  [
                    {
                      ...local,
                      ptyId,
                      state:
                        runtime.getPtyLivenessVerdict(ptyId)?.status === 'live'
                          ? 'working'
                          : 'unverifiable'
                    }
                  ]
                ]
              ])
          }
        },
        links
      ),
    emit: () => {}
  })
  runtime.markPtyLivenessUnverifiable(ptyId, 'relay gone')
  const stop = tracked.start()
  try {
    await tracked.check(owner, 'turn-ended')
    runtime.notifySshStateChanged('host', {
      targetId: 'host',
      status: 'connected',
      error: null,
      reconnectAttempt: 0
    })
    now += 1_000
    await vi.advanceTimersByTimeAsync(1_000)
    runtime.markPtyLivenessLive(ptyId)
    await vi.advanceTimersByTimeAsync(0)
    now += CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    await vi.advanceTimersByTimeAsync(CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS)
    expect(tracked.runningOf(owner)).toBe(true)
  } finally {
    stop()
    tracked.clear()
  }
})

it('starts and rebinds without enumerating saved chats', async () => {
  const saved = await createRestTestRig()
  const runtime = new OrcaRuntimeService(null)
  const list = vi.spyOn(saved.store, 'listConversations')
  const host = runtimeConversationWorkersHost(runtime)
  setStructuredAgentSessionHost(saved.host)
  const stop = host.subscribe?.(() => {})
  const wake = vi.fn()
  const release = host.watchSurface?.(`chat:${owner}`, wake)
  try {
    setStructuredAgentSessionHost(null)
    setStructuredAgentSessionHost(saved.host)
    expect(list).not.toHaveBeenCalled()
    expect(wake).toHaveBeenCalledTimes(2)
  } finally {
    release?.()
    stop?.()
    setStructuredAgentSessionHost(null)
    await saved.dispose()
  }
})
