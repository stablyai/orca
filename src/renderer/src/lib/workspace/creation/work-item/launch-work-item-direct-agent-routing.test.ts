// Race: a version recheck publishes an early snapshot, then its stream drops before the checked one.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { AgentSessionChatProgram } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useAppStore } from '@/store'
import { resolveDirectWorkItemAgent } from './launch-work-item-direct-agent-routing'

const streams = vi.hoisted((): RuntimeRpcSubscriptionHandlers[] => [])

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

beforeEach(() => {
  setLocalRuntimeCapabilitiesForTests([
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY
  ])
})

afterEach(() => {
  streams.length = 0
  setLocalRuntimeCapabilitiesForTests(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const codexFrame = (chatProgram: AgentSessionChatProgram) => ({
  type: 'availability',
  agents: [{ agent: 'codex', state: 'available', chatProgram }]
})

async function pickDefaultAgent(
  settled: AgentSessionChatProgram,
  provisional: AgentSessionChatProgram
) {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/tmp'),
      defaultTuiAgent: 'codex',
      agentDefaultSurface: 'chat'
    },
    ensureDetectedAgents: async () => ['claude'],
    readLocalAgentInventory: () => ({ ids: ['claude'], state: 'successful' })
  })
  const picked = resolveDirectWorkItemAgent({
    worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
    repoHost: { connectionId: null },
    latestStore: useAppStore.getState()
  })
  await vi.waitFor(() => expect(streams).toHaveLength(1))
  streams[0].onEvent(codexFrame(settled))
  streams[0].onEvent({ ...codexFrame(provisional), versionsPending: true })
  streams[0].onClose()
  return (await picked).agent
}

it('picks the detected agent when only a provisional recheck offers the default chat', async () => {
  expect(await pickDefaultAgent('missing', 'installable')).toBe('claude')
})

it('keeps the settled default chat though a provisional recheck lost its program', async () => {
  expect(await pickDefaultAgent('installable', 'missing')).toBe('codex')
})
