// End-to-end host invariants for safe stopAgent-only idle-child retirement on proven external advance.

import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type * as relays from '../../../provider-relay/app-provider-relays'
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
  hostTestAttachParams
} from './testing/structured-agent-session-host-test-data.test-fixture'

const keptRelayPid = vi.hoisted(() => ({ pid: null as number | null }))
vi.mock('../../../provider-relay/app-provider-relays', async (importOriginal) => {
  const actual = await importOriginal<typeof relays>()
  return { ...actual, keptRunningProviderRelayPid: () => keptRelayPid.pid }
})

let activeRig: RestTestRig | null = null

afterEach(async () => {
  keptRelayPid.pid = null
  if (activeRig) {
    await activeRig.dispose()
    activeRig = null
  }
})

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

function runRefreshOn(rig: RestTestRig) {
  const c = rig.host.collaboratorsForTests()
  return refreshOpenStructuredAgentSessionAtRestHistory(
    {
      deps: c.deps,
      sessions: c.sessions,
      runtimeState: c.runtimeState,
      clientDelivery: c.clientDelivery,
      isStarting: (id) => c.runtimeState.startFlights.has(id),
      retireIdleChild: c.lifetime.idleSweep.retireIdleChild
    },
    SESSION
  )
}

async function setupIdleWarmChat(options?: {
  prove?: () => Promise<boolean>
  hasOpenDispatch?: () => boolean
  idleMs?: () => number | null
}) {
  const prove = vi.fn(options?.prove ?? (async () => true))
  const reconcile = vi.fn(
    async ({
      journal,
      record
    }: {
      journal: { appendItem: (...a: never[]) => Promise<unknown> }
      record: { currentFence: number }
    }) => {
      await journal.appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: 'ext-reply-1' } as never,
        {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'External terminal reply' }]
        } as never,
        { fence: record.currentFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE } as never
      )
    }
  )
  const agents = claudeAndCodexAgents({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only exposes at-rest hooks on registry adapter.
    claude: { proveExternalHistoryAdvance: prove, reconcileAtRestHistory: reconcile } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: codex omits proveExternalHistoryAdvance in this PR.
    codex: { reconcileAtRestHistory: reconcile } as never
  })
  const rig = await createRestTestRig({
    agents,
    idleSweep: { intervalMs: 60_000, idleMs: options?.idleMs ?? (() => null) },
    ...(options?.hasOpenDispatch ? { hasOpenDispatch: options.hasOpenDispatch } : {})
  })
  activeRig = rig
  rig.adapter.acquire.mockImplementation(async ({ fence, spawnToken }) => ({
    acquisitionGeneration: `gen-${fence}`,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: 1_700_000_000_000, spawnToken },
    link: {
      linkId: `link-${fence}`,
      handle: claudeProviderHandle(THREAD, 'leaf-1'),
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
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
      providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
    })
  )
  expect(attached.ok).toBe(true)
  await rig.store.setSessionTabVisibility(SESSION, true)
  expect(
    (await rig.host.send(REST_TEST_CALLER, restTestSend('hello', attached.ok ? attached.fence : 1)))
      .ok
  ).toBe(true)
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalled())
  const session = rig.host.collaboratorsForTests().sessions.get(SESSION)!
  await session.journal.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: 'stream-1' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Streaming...' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  expect(session.lastProviderTurnCommit).toBeUndefined()
  const appendTurn = (turnId: string, state: 'running' | 'completed', at: number) =>
    session.journal.appendItem(
      { provider: 'orca', clientMessageId: turnId },
      state === 'running'
        ? { kind: 'turn', turnId, state, startedAt: at }
        : { kind: 'turn', turnId, state, completedAt: at },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await appendTurn('turn-1', 'completed', rig.clock.now + 500)
  expect(session.lastProviderTurnCommit).toMatchObject({
    fence: 1,
    committedAt: rig.clock.now + 500
  })
  return { rig, session, prove, reconcile, runRefresh: () => runRefreshOn(rig), appendTurn }
}

it('retires only the idle child under idle-stop=Never, streams external turns to live subscribers, and resumes cleanly on next send', async () => {
  let advance = false
  const { rig, session, prove, reconcile, runRefresh } = await setupIdleWarmChat({
    prove: async () => advance,
    idleMs: () => null
  })
  const sub = collectSubscriber()
  const unsub = await rig.host.subscribe({
    id: 'sub-live',
    sessionId: SESSION,
    emit: sub.emit
  })
  try {
    // Unchanged transcript keeps the warm child untouched.
    await runRefresh()
    expect(prove).toHaveBeenCalledTimes(1)
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
    expect(session.child).not.toBeNull()

    // External advance retires ONLY the child via stopAgent, keeps journal + subscriber, and syncs.
    advance = true
    const originalChild = session.child
    await runRefresh()
    expect(rig.adapter.closeSession).toHaveBeenCalledTimes(1)
    expect(session.child).toBeNull()
    expect(rig.host.hasSession(SESSION)).toBe(true)
    expect(rig.store.getConversation(SESSION)?.ownerObservation.claimStatus).toBe('released')
    expect(reconcile).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(readerSaw(sub.events).texts).toContain('External terminal reply'))
    expect(originalChild).not.toBeNull()

    // Next send uses ordinary provider resume without automatic restart before send.
    expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
    const freshFence = rig.store.getConversation(SESSION)!.currentFence
    const next = await rig.host.send(REST_TEST_CALLER, restTestSend('follow up', freshFence))
    expect(next.ok).toBe(true)
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2)
  } finally {
    unsub()
  }
})

it('never evicts when busy, guarded by relay/rewind/childWork/dispatch/prompt, or confirmIdle rejects', async () => {
  let openDispatch = false
  const { rig, session, prove, reconcile, runRefresh, appendTurn } = await setupIdleWarmChat({
    hasOpenDispatch: () => openDispatch
  })
  const expectKept = async (zeroProof = true) => {
    prove.mockClear()
    await runRefresh()
    if (zeroProof) {
      expect(prove).not.toHaveBeenCalled()
    }
    expect(rig.adapter.closeSession).not.toHaveBeenCalled()
    expect(reconcile).not.toHaveBeenCalled()
    expect(session.child).not.toBeNull()
  }

  // Open dispatch, provider holds dispatch, childWorkOpen, kept relay, confirmIdle busy/unknown.
  openDispatch = true
  await expectKept(true)
  openDispatch = false

  rig.adapter.holdsDispatch.mockReturnValue(true)
  await expectKept(true)
  rig.adapter.holdsDispatch.mockReturnValue(false)

  const delivery = rig.host.collaboratorsForTests().clientDelivery
  delivery.publishChildWork(SESSION, [
    {
      type: 'live',
      observedAt: rig.clock.now,
      child: {
        handle: { idKind: 'task_id', id: 'bg-1' },
        kind: 'agent',
        residency: 'background',
        state: 'working',
        stoppable: false
      }
    }
  ])
  await vi.waitFor(() => expect(delivery.childWorkOpen(SESSION)).toBe(true))
  await expectKept(true)
  delivery.publishChildWork(SESSION, [
    {
      type: 'ended',
      observedAt: rig.clock.now + 10,
      handle: { idKind: 'task_id', id: 'bg-1' },
      outcome: 'succeeded'
    }
  ])
  await vi.waitFor(() => expect(delivery.childWorkOpen(SESSION)).toBe(false))

  keptRelayPid.pid = 9999
  await expectKept(true)
  keptRelayPid.pid = null

  // In-flight rewind blocks with 0 proof I/O.
  const origGetConv = rig.store.getConversation.bind(rig.store)
  const convSpy = vi.spyOn(rig.store, 'getConversation').mockImplementation((id) => {
    const view = origGetConv(id)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: synthetic rewind phase for guard check.
    return view ? { ...view, rewind: { phase: 'prepared' } as never } : view
  })
  await expectKept(true)
  convSpy.mockRestore()

  rig.adapter.confirmIdle.mockResolvedValueOnce('busy')
  await expectKept(false)
  expect(prove).toHaveBeenCalledTimes(1)

  rig.adapter.confirmIdle.mockResolvedValueOnce('unknown')
  await expectKept(false)
  expect(prove).toHaveBeenCalledTimes(1)

  // Active turn blocks with 0 proof I/O.
  await appendTurn('turn-active', 'running', rig.clock.now + 600)
  await expectKept(true)

  // Pending approval blocks with 0 proof I/O.
  await appendTurn('turn-active', 'completed', rig.clock.now + 700)
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'approval-1' },
    {
      kind: 'approval',
      title: 'Run cmd',
      detail: null,
      options: [{ id: 'allow', label: 'Allow' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await expectKept(true)
})

it('cancels retirement when a concurrent send races proof or confirmIdle, and keeps chat open when stop fails', async () => {
  const proofGate = deferred<boolean>()
  const { rig, session, reconcile, runRefresh, appendTurn } = await setupIdleWarmChat({
    prove: () => proofGate.promise
  })

  // Race 1: send arrives while proof is awaiting -> warm child stays alive and takes the send.
  const firstRefresh = runRefresh()
  await vi.waitFor(() => expect(rig.adapter.closeSession).not.toHaveBeenCalled())
  const racedSend = await rig.host.send(REST_TEST_CALLER, restTestSend('concurrent send', 1))
  expect(racedSend.ok).toBe(true)
  proofGate.resolve(true)
  await firstRefresh
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  expect(reconcile).not.toHaveBeenCalled()
  expect(session.child).not.toBeNull()

  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
  await appendTurn('turn-2', 'completed', rig.clock.now + 900)

  // Race 2: send arrives while confirmIdle is awaiting -> retirement cancelled, child stays warm.
  const confirmGate = deferred<'idle'>()
  rig.adapter.confirmIdle.mockImplementationOnce(() => confirmGate.promise)
  const prove = vi.fn(async () => true)
  const reg = rig.host.collaboratorsForTests().deps.agents.registration('claude')!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mutates mock adapter hook.
  ;(
    reg.adapter as { proveExternalHistoryAdvance?: () => Promise<boolean> }
  ).proveExternalHistoryAdvance = prove
  const secondRefresh = runRefresh()
  await vi.waitFor(() => expect(rig.adapter.confirmIdle).toHaveBeenCalledTimes(1))
  expect((await rig.host.send(REST_TEST_CALLER, restTestSend('race confirm', 1))).ok).toBe(true)
  confirmGate.resolve('idle')
  await secondRefresh
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  expect(session.child).not.toBeNull()

  await vi.waitFor(() => {
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(3)
    expect(rig.host.collaboratorsForTests().runtimeState.hasDeliveryWork(SESSION)).toBe(false)
  })
  await appendTurn('turn-3', 'completed', rig.clock.now + 1_100)

  // Race 3: failure proof — unproven child close leaves journal open and skips reconcile.
  rig.adapter.closeSession.mockResolvedValueOnce(false)
  await runRefresh()
  expect(rig.adapter.closeSession).toHaveBeenCalledTimes(1)
  expect(reconcile).not.toHaveBeenCalled()
  expect(rig.host.hasSession(SESSION)).toBe(true)
})

it('bails with zero I/O for adapters without proveExternalHistoryAdvance', async () => {
  const reconcile = vi.fn(async () => {})
  const rig = await createRestTestRig({
    agents: claudeAndCodexAgents({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double without proof hook.
      claude: { reconcileAtRestHistory: reconcile } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double without proof hook.
      codex: { reconcileAtRestHistory: reconcile } as never
    })
  })
  activeRig = rig
  rig.adapter.acquire.mockImplementation(async ({ fence, spawnToken }) => ({
    acquisitionGeneration: `codex-${fence}`,
    process: { hostId: 'local', pid: 5252, processStartTimeMs: 1_700_000_000_000, spawnToken },
    link: {
      linkId: `link-${fence}`,
      handle: codexProviderHandle(THREAD),
      origin: 'created',
      mintedAtFence: fence,
      observedAt: rig.clock.now
    }
  }))
  await foundRestTestChat(rig)
  await runRefreshOn(rig)
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  expect(reconcile).not.toHaveBeenCalled()
})
