// @vitest-environment happy-dom
// Race: a refresh publishes an early snapshot, then its stream drops before the version-checked one.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { AgentSessionChatProgram } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import { canonicalSourceControlActionSelection } from '#shared/source-control/ai/recipes/source-control-action-selection'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useAppStore } from '@/store'
import { useSavedSourceControlActionStart } from './use-saved-source-control-action-start'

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
  // No agent CLI is installed, so only the host's published chat program can admit the start.
  useAppStore.setState({
    ensureDetectedAgents: async () => [],
    readLocalAgentInventory: () => ({ ids: [], state: 'successful' })
  })
})

afterEach(() => {
  cleanup()
  streams.length = 0
  setLocalRuntimeCapabilitiesForTests(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const codexFrame = (chatProgram: AgentSessionChatProgram) => ({
  type: 'availability',
  agents: [{ agent: 'codex', state: 'available', chatProgram }]
})

async function startSavedCodexChat(
  settled: AgentSessionChatProgram,
  provisional: AgentSessionChatProgram
) {
  const started: { agent: string; preferredSurface?: 'chat'; route?: string }[] = []
  let fallbacks = 0
  const { result } = renderHook(() => useSavedSourceControlActionStart())
  await act(async () => {
    const start = result.current.start({
      selection: canonicalSourceControlActionSelection({ agentId: 'codex', surface: 'chat' }),
      basePrompt: 'Fix the failing check',
      actionId: 'fixChecks',
      repo: null,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      connectionId: null,
      promptDelivery: 'auto-submit',
      launchSource: 'source_control_recovery',
      onStart: ({ agent, preferredSurface, launchChoice }) => {
        started.push({ agent, preferredSurface, route: launchChoice?.route })
        return true
      },
      onClose: () => {},
      onFallback: () => {
        fallbacks += 1
      }
    })
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    streams[0].onEvent(codexFrame(settled))
    streams[0].onEvent({ ...codexFrame(provisional), versionsPending: true })
    streams[0].onClose()
    await start
  })
  return { started, fallbacks }
}

it('starts the saved chat on the settled answer though the provisional refresh lost its program', async () => {
  expect(await startSavedCodexChat('available', 'missing')).toEqual({
    started: [{ agent: 'codex', preferredSurface: 'chat', route: 'structured-native-chat' }],
    fallbacks: 0
  })
})

it('does not start a saved chat that only a provisional refresh offers', async () => {
  expect(await startSavedCodexChat('missing', 'available')).toEqual({ started: [], fallbacks: 1 })
})
