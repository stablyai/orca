import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useAppStore } from '@/store'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from '@/runtime/local-structured-session-tabs-sync/inventory-generation-fence'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import type * as RuntimeCapabilityProof from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type * as WorktreeActivation from '@/lib/workspace/activation/worktree-activation'
import { openDesktopStructuredSession } from './activate-ai-vault-structured-session'

const CHAT = 'chat-without-tab'
const PAIRED = { kind: 'environment', environmentId: ENV } as const
function selectWorkspace(worktreeId: string) {
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceKey: null,
    activeView: 'terminal'
  })
}

function located(sessionId: string, worktreeId = WT) {
  return { location: { kind: 'chat', sessionId, worktreeId } }
}

function deferredFixtureReveal() {
  const started = Promise.withResolvers<void>()
  const reveal = Promise.withResolvers<unknown>()
  return {
    started: started.promise,
    resolve: reveal.resolve,
    respond: async (method: string) => {
      if (method === 'orchestration.partyLocation') {
        return located(CHAT)
      }
      if (method === 'agentSession.reveal') {
        started.resolve()
        return reveal.promise
      }
      return makeSnapshot([])
    }
  }
}

const rpc = vi.hoisted(() => vi.fn<(method: string) => Promise<unknown>>())
const capabilityProbe = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const { ANSWERING_TRANSPORT, runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const withLayoutApply = runtimeRpcClientWithLayoutApply(
    await importOriginal<typeof RuntimeRpcCallModule>()
  )
  const mocked = {
    ...withLayoutApply,
    callRuntimeRpc: (
      target: Parameters<typeof withLayoutApply.callRuntimeRpc>[0],
      method: string,
      params?: unknown
    ) =>
      target.kind === 'local' && method === 'layout.apply'
        ? withLayoutApply.callRuntimeRpc(target, method, params)
        : rpc(method),
    callRuntimeRpcResponse: async (_host: unknown, method: string) => ({
      ok: true,
      result: await rpc(method)
    })
  }
  const transport = Object.getOwnPropertyDescriptor(withLayoutApply, ANSWERING_TRANSPORT)
  if (transport) {
    Object.defineProperty(mocked, ANSWERING_TRANSPORT, transport)
  }
  return mocked
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', async (load) => ({
  ...(await load<typeof RuntimeCapabilityProof>()),
  runtimeEnvironmentSupportsCapability: capabilityProbe
}))
vi.mock('@/lib/workspace/activation/worktree-activation', async (load) => ({
  ...(await load<typeof WorktreeActivation>()),
  activateAndRevealWorktree: (worktreeId: string) => selectWorkspace(worktreeId)
}))

let main: TabsDrawnFromMain | undefined

beforeEach(async () => {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
  selectWorkspace(WT)
  rpc.mockReset()
  capabilityProbe.mockReset().mockResolvedValue(true)
  main = await drawTabsFromMain(useAppStore)
})

afterEach(() => {
  vi.useRealTimers()
  main?.close()
  main = undefined
})

it('does not navigate after a browse opening has been replaced during reveal', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)
  const original = 'repo::/original-workspace'
  const first = { mode: 'browse', initialQuery: 'first' }
  selectWorkspace(original)
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: first })
  const opening = openDesktopStructuredSession(
    { kind: 'history', structuredSession: { sessionId: CHAT, workspaceId: WT } },
    { target: PAIRED, current: () => useAppStore.getState().modalData === first }
  )
  await reveal.started
  const second = { mode: 'browse', initialQuery: 'second' }
  useAppStore.setState({ modalData: second })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  expect(await opening).toEqual({ kind: 'superseded' })
  expect(useAppStore.getState().activeWorktreeId).toBe(original)
  expect(useAppStore.getState().modalData).toBe(second)
})

it('reports a completed browse activation when its own tab change dismisses history', async () => {
  rpc.mockResolvedValue(makeSnapshot([]))
  const start = { mode: 'browse', initialQuery: 'first' }
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: start })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  const stop = useAppStore.subscribe(() => {
    if (
      useAppStore.getState().getActiveTab(WT)?.entityId === CHAT &&
      useAppStore.getState().activeModal === 'agent-session-history'
    ) {
      useAppStore.setState({ activeModal: 'none', modalData: {} })
    }
  })
  try {
    const result = await openDesktopStructuredSession(
      { kind: 'history', structuredSession: { sessionId: CHAT, workspaceId: WT } },
      { target: PAIRED, current: () => useAppStore.getState().modalData === start }
    )
    expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
    expect(useAppStore.getState().activeModal).toBe('none')
    expect(result).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  } finally {
    stop()
  }
})

it('keeps a separate wanted open when the initiating browse dialog is dismissed', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)
  const first = { mode: 'browse', initialQuery: 'first' }
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: first })
  const source = {
    kind: 'history',
    structuredSession: { sessionId: CHAT, workspaceId: WT }
  } as const
  const browse = openDesktopStructuredSession(source, {
    target: PAIRED,
    current: () => useAppStore.getState().modalData === first
  })
  await reveal.started
  const independent = openDesktopStructuredSession(source, { target: PAIRED })
  useAppStore.setState({ activeModal: 'none', modalData: {} })
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  expect(await independent).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
  expect(await browse).toEqual({ kind: 'superseded' })
})

it('does not report a shared open to a scoped participant that no longer wants it', async () => {
  const reveal = deferredFixtureReveal()
  rpc.mockImplementation(reveal.respond)
  const source = {
    kind: 'history',
    structuredSession: { sessionId: CHAT, workspaceId: WT }
  } as const
  let joiningCurrent = true
  const opening = openDesktopStructuredSession(source, { target: PAIRED, current: () => true })
  await reveal.started
  const joining = openDesktopStructuredSession(source, {
    target: PAIRED,
    current: () => joiningCurrent
  })
  joiningCurrent = false
  useAppStore.getState().createUnifiedTab(WT, 'agent-session', {
    entityId: CHAT,
    label: 'Restored chat',
    executionHostId: 'runtime:web-env-1',
    activate: false
  })
  reveal.resolve({ ok: true, sessionId: CHAT, workspaceId: WT, agent: 'codex' })
  expect(await opening).toMatchObject({ kind: 'opened', target: { sessionId: CHAT } })
  expect(await joining).toEqual({ kind: 'superseded' })
  expect(useAppStore.getState().getActiveTab(WT)?.entityId).toBe(CHAT)
})
