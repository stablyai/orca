import { rmSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { encodeClaudeProjectPath } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { createClaudeAtRestHistoryReconciler } from '../../../claude/transcripts/claude-at-rest-history'
import { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import { structuredWorkerOwesWork } from '../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import {
  claudeTurn,
  claudeReply,
  claudePrompt,
  writeClaudeRows
} from '../../../claude/transcripts/claude-at-rest-history.test-fixture'
import { StructuredAgentSessionSettledTurnRoutes } from './structured-agent-session-settled-turn-routes'
import type { DispatchWorkCheck } from './structured-agent-session-idle-child-history-refresh'
import { ReaderSlot } from '../../agent-session-journal/journal-sql-reader-slot'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import {
  recordRolloutPayload,
  resetRolloutConfigForTests
} from '../../../updater/rollout/rollout-flags'
import { claudeAndCodexAgents } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { refreshOpenStructuredAgentSessionAtRestHistory } from './structured-agent-session-at-rest-history-refresh'
import {
  collectSubscriber,
  createRestTestRig,
  foundRestTestChat,
  readerSaw,
  REST_TEST_CALLER,
  restTestSend,
  type RestTestRig
} from './testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  HOST_TEST_LOCATION,
  hostTestAttachParams
} from './testing/structured-agent-session-host-test-data.test-fixture'

const io = vi.hoisted(() => ({ stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  const count =
    (k: keyof typeof io, fn: (...args: never[]) => unknown) =>
    (...args: never[]) => (io[k]++, fn(...args))
  return {
    ...fs,
    stat: count('stat', fs.stat),
    open: count('open', fs.open),
    readdir: count('readdir', fs.readdir),
    opendir: count('opendir', fs.opendir),
    readFile: count('readFile', fs.readFile)
  }
})

let active: RestTestRig | undefined
beforeEach(() =>
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
)
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetRolloutConfigForTests()
  rmSync(join(getCanonicalUserDataPath(), 'rollout-flags.json'), { force: true })
  await active?.dispose()
  active = undefined
})

async function warmChat(hasOpenDispatch?: DispatchWorkCheck) {
  const history = createClaudeAtRestHistoryReconciler()
  const agents = claudeAndCodexAgents({
    ...claudeAndCodexAgents().registration('claude')!.adapter,
    proveExternalHistoryAdvance: history.proveAdvance,
    reconcileAtRestHistory: history.reconcile
  })
  const rig = await createRestTestRig({
    agents,
    hasOpenDispatch,
    idleSweep: { intervalMs: 60000, idleMs: () => null }
  })
  active = rig
  const cwd = join(rig.root, 'repo')
  const dir = join(rig.root, 'projects', encodeClaudeProjectPath(cwd))
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${THREAD}.jsonl`)
  const base = claudeTurn('0', null, 0, 'Initial', 'Initial reply')
  const write = (suffix: Record<string, unknown>[]) =>
    writeClaudeRows(
      path,
      [...base, ...suffix].map((row) => ({ ...row, sessionId: THREAD }))
    )
  await write([])
  rig.adapter.acquire.mockImplementation(async ({ fence, spawnToken }) => ({
    launchAccount: {
      kind: 'fresh',
      route: 'unknown',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: rig.root }
    } as const,
    acquisitionGeneration: `gen-${fence}`,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: 1700000000000, spawnToken },
    link: {
      linkId: `link-${fence}`,
      handle: claudeProviderHandle(THREAD, 'a0'),
      origin: rig.store.getRecord(SESSION)?.providerHandleChain.length ? 'resumed' : 'created',
      mintedAtFence: fence,
      observedAt: rig.clock.now
    }
  }))
  const attached = await rig.host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      provider: 'claude',
      agent: 'claude',
      location: { ...HOST_TEST_LOCATION, workspaceId: composeWorktreeId('repo', cwd) },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: rig.root },
      providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
    })
  )
  expect(attached.ok).toBe(true)
  await rig.store.setSessionTabVisibility(SESSION, true)
  const send = async (text: string, count: number) => {
    expect(
      (
        await rig.host.send(
          REST_TEST_CALLER,
          restTestSend(text, rig.store.getConversation(SESSION)!.currentFence)
        )
      ).ok
    ).toBe(true)
    const { conversationDelivery, runtimeState } = rig.host.collaboratorsForTests()
    await conversationDelivery.loop.wake(SESSION)
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(count)
    expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false)
  }
  await send('Initial', 1)
  const ctx = rig.host.collaboratorsForTests()
  const session = ctx.sessions.get(SESSION)!
  const settle = (turnId: string) =>
    session.journal.appendItem(
      { provider: 'orca', clientMessageId: turnId },
      { kind: 'turn', turnId, state: 'completed', completedAt: rig.clock.now + 50000 },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await settle('u0')
  const refresh = () =>
    refreshOpenStructuredAgentSessionAtRestHistory(
      {
        ...ctx,
        isStarting: (id) => ctx.runtimeState.startFlights.has(id),
        retireIdleChild: ctx.lifetime.idleSweep.retireIdleChild
      },
      SESSION
    )
  return { rig, session, refresh, write, send, settle }
}

const outside = claudeTurn('1', 'd0', 10, 'Outside', 'Terminal reply')

const exitCommand = claudePrompt('exit', 'd1', 13, '<command-name>/exit</command-name>')
const exitOutput = claudePrompt(
  'stdout',
  'exit',
  14,
  '<local-command-stdout>Bye!</local-command-stdout>'
)

// #70589 guards one stat and zero journal reads, transcript opens or directory walks per unchanged warm focus.
it('keeps unchanged warm focus metadata-only despite unrelated journal writes and rejects incomplete or divergent tails', async () => {
  const { rig, session, refresh, write, settle } = await warmChat()
  const requests = vi.spyOn(ReaderSlot.prototype, 'request')
  await refresh()
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'noise' },
    { kind: 'status', text: 'updated' },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.serialize(SESSION, async () => {})
  await session.activityRead
  requests.mockClear()
  Object.assign(io, { stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 })
  for (let i = 0; i < 100; i++) {
    await refresh()
  }
  expect(io).toEqual({ stat: 100, open: 0, readdir: 0, opendir: 0, readFile: 0 })
  expect(requests).not.toHaveBeenCalled()
  await settle('u1')
  await write(outside)
  const prompts = vi.spyOn(session.journal.reads, 'claudeHistoryPrompts')
  const items = vi.spyOn(session.journal.reads, 'historyItems')
  await refresh()
  expect(prompts).not.toHaveBeenCalled()
  expect(items).not.toHaveBeenCalled()
  await settle('u0')
  for (const suffix of [
    [claudeReply('fix', 'd0', 5, 'Updated reply')],
    [claudePrompt('u1', 'd0', 10, 'Outside'), claudeReply('a1', 'u1', 11, 'Partial', null)],
    claudeTurn('x', 'missing', 5, 'Branch', 'Unrelated'),
    [...outside, exitCommand],
    [...outside, claudePrompt('exit', 'd1', 13, 'Unanswered'), exitOutput],
    [...outside, exitCommand, exitOutput, claudePrompt('after', 'stdout', 15, 'Unanswered')],
    [...outside, claudePrompt('u2', 'd1', 14, 'Next')],
    [...claudeTurn('x', 'd0', 5, 'Branch', 'Unrelated'), ...outside]
  ]) {
    await write(suffix)
    await refresh()
  }
  expect(rig.adapter.confirmIdle).not.toHaveBeenCalled()
  expect(session.child).not.toBeNull()
})

it.each([false, true])(
  'releases only the stale attachment under Never and delivers an older-clock exchange once (terminal exit %s)',
  async (exited) => {
    const { rig, session, refresh, write, send } = await warmChat()
    const sub = collectSubscriber()
    const delivered = Promise.withResolvers<void>()
    const unsubscribe = await rig.host.subscribe({
      id: 'viewer',
      sessionId: SESSION,
      emit: (event) => {
        sub.emit(event)
        if (readerSaw(sub.events).texts.includes('Terminal reply')) {
          delivered.resolve()
        }
      }
    })
    try {
      await write(exited ? [...outside, exitCommand, exitOutput] : outside)
      await refresh()
      expect(session.child).toBeNull()
      expect(rig.host.hasSession(SESSION)).toBe(true)
      await refresh()
      await delivered.promise
      expect(readerSaw(sub.events).texts.filter((t) => t === 'Terminal reply')).toHaveLength(1)
      await send('follow up', 2)
      expect(rig.adapter.acquire).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  }
)

it('applies the terminal-history-sync switch live both ways on a stable build with zero work while off', async () => {
  const prevEnv = getAppEnvironment()
  setAppEnvironment({ ...prevEnv, getVersion: () => '1.4.318' })
  const { rig, session, refresh, write } = await warmChat()
  const sync = (state: 'off' | 'default') =>
    recordRolloutPayload({ rollout: { version: 1, flags: { 'terminal-history-sync': { state } } } })
  const sub = collectSubscriber()
  const delivered = Promise.withResolvers<void>()
  const unsubscribe = await rig.host.subscribe({
    id: 'switch-viewer',
    sessionId: SESSION,
    emit: (event) => {
      sub.emit(event)
      if (readerSaw(sub.events).texts.includes('Terminal reply')) {
        delivered.resolve()
      }
    }
  })
  try {
    const requests = vi.spyOn(ReaderSlot.prototype, 'request')
    await refresh()
    await rig.host.serialize(SESSION, async () => {})
    await session.activityRead
    requests.mockClear()
    Object.assign(io, { stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 })
    for (let i = 0; i < 100; i++) {
      await refresh()
    }
    expect(io).toEqual({ stat: 100, open: 0, readdir: 0, opendir: 0, readFile: 0 })
    expect(requests).not.toHaveBeenCalled()

    await write(outside)
    await sync('off')
    requests.mockClear()
    Object.assign(io, { stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 })
    for (let i = 0; i < 100; i++) {
      await refresh()
    }
    expect(io).toEqual({ stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 })
    expect(requests).not.toHaveBeenCalled()
    expect(rig.adapter.confirmIdle).not.toHaveBeenCalled()
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
    expect(session.child).not.toBeNull()
    expect(readerSaw(sub.events).texts).not.toContain('Terminal reply')

    await sync('default')
    await refresh()
    expect(session.child).toBeNull()
    await delivered.promise
    expect(readerSaw(sub.events).texts.filter((t) => t === 'Terminal reply')).toHaveLength(1)
  } finally {
    unsubscribe()
    setAppEnvironment(prevEnv)
  }
})

it('lets a send win during idle confirmation and abandons a changed source', async () => {
  const { rig, session, refresh, write, send, settle } = await warmChat()
  await write(outside)
  const confirmation = Promise.withResolvers<'idle'>()
  const confirming = Promise.withResolvers<void>()
  rig.adapter.confirmIdle.mockImplementationOnce(() => {
    confirming.resolve()
    return confirmation.promise
  })
  const flight = refresh()
  await confirming.promise
  await send('concurrent', 2)
  confirmation.resolve('idle')
  await flight
  await settle('u-other')
  rig.adapter.confirmIdle.mockImplementationOnce(async () => {
    await write([])
    return 'idle' as const
  })
  await refresh()
  expect(rig.adapter.confirmIdle).toHaveBeenCalledTimes(2)
  expect(session.child).not.toBeNull()
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
})

it('keeps the same attachment when a terminal rewind removes the exchange during provider drain', async () => {
  const { rig, session, refresh, write } = await warmChat()
  const child = session.child
  const runtime = rig.host.collaboratorsForTests().runtimeState
  const flush = runtime.flushEventSink.bind(runtime)
  await write(outside)
  vi.spyOn(runtime, 'flushEventSink').mockImplementationOnce(async (...args) => {
    await write([])
    return flush(...args)
  })
  await refresh()
  expect(session.child).toBe(child)
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  await write(outside)
  await refresh()
  expect(session.child).toBeNull()
})

it('admits a send on the same child without waiting for a stalled retirement drain', async () => {
  const { rig, session, refresh, write, send } = await warmChat()
  const child = session.child
  await write(outside)
  const drain = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  vi.spyOn(rig.host.collaboratorsForTests().runtimeState, 'flushEventSink').mockImplementationOnce(
    async () => {
      entered.resolve()
      await drain.promise
      return true
    }
  )
  const flight = refresh()
  try {
    await entered.promise
    await send('concurrent', 2)
    await flight
    expect(session.child).toBe(child)
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  } finally {
    drain.resolve()
  }
})

it('does no transcript work while a new root turn is running and checks the same bytes after settlement', async () => {
  const { session, refresh, write, settle } = await warmChat()
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'busy' },
    { kind: 'turn', turnId: 'busy', state: 'running' },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await write([
    ...outside.slice(0, 1),
    claudeReply('a1', 'u1', 11, 'Terminal reply', null),
    outside[2],
    ...claudeTurn('2', 'd1', 14, 'Again', 'Second reply')
  ])
  io.open = 0
  const prompts = vi.spyOn(session.journal.reads, 'claudeHistoryPrompts')
  for (let i = 0; i < 10; i++) {
    await refresh()
  }
  expect(io.open).toBe(0)
  expect(prompts).not.toHaveBeenCalled()
  await settle('busy')
  await refresh()
  expect(session.child).toBeNull()
})

it('abandons remaining journal and file reads when a read-only operation interrupts the drain', async () => {
  const { rig, session, refresh, write } = await warmChat()
  await write(outside)
  const entered = Promise.withResolvers<void>()
  const drain = Promise.withResolvers<boolean>()
  vi.spyOn(rig.host.collaboratorsForTests().runtimeState, 'flushEventSink').mockImplementationOnce(
    () => {
      entered.resolve()
      return drain.promise
    }
  )
  const flight = refresh()
  await entered.promise
  await rig.host.serialize(SESSION, async () => session.child?.phase)
  await flight
  const requests = vi.spyOn(ReaderSlot.prototype, 'request')
  const stats = io.stat
  drain.resolve(true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(requests).not.toHaveBeenCalled()
  expect(io.stat).toBe(stats)
  expect(session.child?.phase).toBe('ready')
})

it('checks only the file stamp while dispatch custody blocks a proven exchange and retries when released', async () => {
  let busy = true
  const dispatch = vi.fn<DispatchWorkCheck>((_, settlement) => {
    if (busy && settlement) {
      settlement.dispatchBlocked = () => busy
    }
    return busy
  })
  const { rig, session, refresh, write } = await warmChat(dispatch)
  await write(outside)
  const aliases = vi.spyOn(session.journal.reads, 'claudeHistoryPrompts')
  await refresh()
  expect(session.child?.phase).toBe('ready')
  expect(aliases).toHaveBeenCalledTimes(1)
  await rig.host.serialize(SESSION, async () => {})
  await session.activityRead
  const requests = vi.spyOn(ReaderSlot.prototype, 'request')
  dispatch.mockClear()
  Object.assign(io, { stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 })
  for (let i = 0; i < 100; i++) {
    await refresh()
  }
  expect(io).toEqual({ stat: 100, open: 0, readdir: 0, opendir: 0, readFile: 0 })
  expect(requests).not.toHaveBeenCalled()
  expect(dispatch).not.toHaveBeenCalled()
  expect(rig.adapter.confirmIdle).not.toHaveBeenCalled()
  busy = false
  await refresh()
  expect(session.child).toBeNull()
  expect(io.open).toBe(1)
})

it('admits a successful retry after a failed terminal exchange but never the failure by itself', async () => {
  const { session, refresh, write, rig } = await warmChat()
  const failure = [
    claudePrompt('u1', 'd0', 10, 'First try'),
    { ...claudeReply('a1', 'u1', 11, 'Failed', null), isApiErrorMessage: true },
    outside[2]!
  ]
  await write(failure)
  await refresh()
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  const sub = collectSubscriber()
  const delivered = Promise.withResolvers<void>()
  const unsubscribe = await rig.host.subscribe({
    id: 'retry',
    sessionId: SESSION,
    emit: (event) => {
      sub.emit(event)
      if (readerSaw(sub.events).texts.includes('Success')) {
        delivered.resolve()
      }
    }
  })
  try {
    await write([...failure, ...claudeTurn('2', 'd1', 14, 'Retry', 'Success')])
    await refresh()
    expect(session.child).toBeNull()
    await delivered.promise
    expect(readerSaw(sub.events).texts.filter((t) => t === 'Success')).toHaveLength(1)
  } finally {
    unsubscribe()
  }
})

it('skips the publication scan on a provider without warm proofs unless a listener needs it', async () => {
  const rig = await createRestTestRig()
  active = rig
  await foundRestTestChat(rig)
  const ctx = rig.host.collaboratorsForTests()
  await ctx.conversationDelivery.loop.wake(SESSION)
  const session = ctx.sessions.get(SESSION)!
  expect(session.child?.phase).toBe('ready')
  // The host's bound sink already listens. Exercise both listener states with the same real commit.
  const routes = new StructuredAgentSessionSettledTurnRoutes(ctx.deps.logger, () => ctx.deps.agents)
  let reads = 0
  const unwatch = session.journal.observeCommits((commit) => {
    const tracked = {
      ...commit,
      get publication() {
        reads++
        return commit.publication
      }
    }
    routes.deliver(SESSION, session.journal, tracked, session, ctx.now)
  })
  const settle = (turnId: string) =>
    session.journal.appendItem(
      { provider: 'orca', clientMessageId: turnId },
      { kind: 'turn', turnId, state: 'completed', completedAt: rig.clock.now },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await settle('first')
  expect(reads).toBe(0)
  expect(session.lastProviderTurnCommit).toBeUndefined()
  const listener = vi.fn()
  const unsubscribe = routes.observe(SESSION, session.journal, listener)
  try {
    await settle('second')
    expect(reads).toBe(1)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(session.lastProviderTurnCommit).toBeUndefined()
  } finally {
    unwatch()
    unsubscribe()
  }
})

it('checks dispatch custody once at each side of the journal preflight and rechecks after drain', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { rig, refresh, session, write } = await warmChat((record) =>
      structuredWorkerOwesWork(db, record)
    )
    await write(outside)
    const queries = vi.spyOn(db.db, 'prepare')
    const reads = () =>
      queries.mock.calls.filter(([sql]) => sql.includes('FROM worker_terminal_resources')).length
    let beforeConfirm = -1
    let afterDrain = -1
    rig.adapter.confirmIdle.mockImplementationOnce(async () => {
      beforeConfirm = reads()
      return 'idle' as const
    })
    const runtime = rig.host.collaboratorsForTests().runtimeState
    const flush = runtime.flushEventSink.bind(runtime)
    vi.spyOn(runtime, 'flushEventSink').mockImplementationOnce(async (...args) => {
      const result = await flush(...args)
      afterDrain = reads()
      return result
    })
    await refresh()
    expect(session.child).toBeNull()
    expect(beforeConfirm).toBe(2)
    expect(reads() - afterDrain).toBe(3)
  } finally {
    db.close()
  }
})
