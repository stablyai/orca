// Race: a workspace opens while the first availability answer is still an early, unchecked snapshot.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { AgentSessionChatProgram } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { acquireHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useAppStore } from '@/store'
import { gateAndReseedEmptyWorkspace } from './worktree-activation-gated-empty-reseed'

const streams = vi.hoisted((): RuntimeRpcSubscriptionHandlers[] => [])
const hostRequests = vi.hoisted((): { method: string; params: unknown }[] => [])

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: string,
    _params: unknown,
    handlers: RuntimeRpcSubscriptionHandlers
  ) => {
    streams.push(handlers)
    return { unsubscribe: () => {} }
  }
}))

// The host never answers, so the test sees only which surface activation asked for.
vi.mock('@/runtime/rpc/calls/local-runtime-call', async (original) => ({
  ...(await original<object>()),
  callLocalRuntime: (method: string, params: unknown) => {
    hostRequests.push({ method, params })
    return new Promise(() => {})
  }
}))

beforeEach(() => {
  setLocalRuntimeCapabilitiesForTests([
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY
  ])
})

afterEach(() => {
  streams.length = 0
  hostRequests.length = 0
  setLocalRuntimeCapabilitiesForTests(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const codexFrame = (chatProgram: AgentSessionChatProgram) => ({
  type: 'availability',
  agents: [{ agent: 'codex', state: 'available', chatProgram }]
})

async function tick(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    await Promise.resolve()
  }
}

it('opens the default chat once versions settle instead of seeding a shell on the early snapshot', async () => {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/tmp'),
      defaultTuiAgent: 'codex',
      agentDefaultSurface: 'chat'
    },
    workspaceSessionReady: true,
    terminalStartupRestorationReady: true,
    activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    localDetectedAgentIdsByContext: { host: [] },
    ensureDetectedAgents: async () => [],
    readLocalAgentInventory: () => ({ ids: [], state: 'successful' })
  })
  const release = acquireHostStructuredAgentAvailability({
    target: { kind: 'local' },
    executionHostId: 'local',
    runtimeId: null,
    pairingRevision: undefined
  })
  streams[0].onEvent({ ...codexFrame('installable'), versionsPending: true })
  const shells = () => useAppStore.getState().tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? []

  gateAndReseedEmptyWorkspace(FLOATING_TERMINAL_WORKTREE_ID, {
    callerProvidesSurface: false,
    seedUserDefaultSurface: true
  })
  await tick()
  expect(shells()).toEqual([])
  expect(hostRequests).toEqual([])

  streams[0].onEvent(codexFrame('installable'))
  await tick()
  expect(shells()).toEqual([])
  expect(hostRequests).toEqual([
    {
      method: 'agentSession.createSupport',
      params: { worktree: 'id:global-floating-terminal', agent: 'codex' }
    }
  ])
  release()
})
