// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { AGENT_SESSION_AVAILABILITY_METHOD } from '../../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { AGENT_SESSION_AGENTS_METHOD } from '../../../../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import {
  STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { wslDistroStoppedMessage } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { readHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/host-structured-agent-availability'
import { readDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { warmNewTabAgentMenuData } from './tab-bar-new-tab-menu-preload'

const LOCAL_CAPS = [
  STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
] as const

describe('warmNewTabAgentMenuData', () => {
  beforeEach(() => {
    setLocalRuntimeCapabilitiesForTests(null)
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setLocalRuntimeCapabilitiesForTests(null)
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('warms capabilities, detected agents, and availability from cold state, then releases the stream while keeping cached data', async () => {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/warmup-local`, repoId: TEST_REPO.id })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      activeWorktreeId: worktree.id,
      settings: {
        ...getDefaultSettings('/synthetic'),
        nativeChatProviders: { claude: true, codex: true }
      }
    })

    const unsubscribe = vi.fn()
    let emitAvailability: ((response: unknown) => void) | null = null
    const detectAgents = vi.fn(async (_args?: { wakeWslDistro?: boolean }) => ['claude', 'codex'])
    const getStatus = vi.fn(async () => ({ capabilities: [...LOCAL_CAPS] }))
    const call = vi.fn(async (req: { method: string }) => {
      if (req.method === AGENT_SESSION_AGENTS_METHOD) {
        return {
          ok: true,
          result: {
            agents: [
              { agent: 'claude', capabilities: { mcpServers: true } },
              { agent: 'codex', capabilities: { mcpServers: true } }
            ]
          },
          _meta: {}
        }
      }
      return { ok: true, result: {}, _meta: {} }
    })
    const subscribe = vi.fn(
      async (req: { method: string }, onResponse: (response: unknown) => void) => {
        if (req.method === AGENT_SESSION_AVAILABILITY_METHOD) {
          emitAvailability = onResponse
        }
        return { unsubscribe }
      }
    )

    vi.stubGlobal('api', {
      preflight: { detectAgents },
      runtime: { getStatus, call, subscribe }
    })

    // Fire two concurrent warmups while local capabilities are still unlearned.
    const first = warmNewTabAgentMenuData(worktree.id)
    const second = warmNewTabAgentMenuData(worktree.id)

    await vi.waitFor(() => expect(emitAvailability).not.toBeNull())
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(unsubscribe).not.toHaveBeenCalled()

    emitAvailability!({
      ok: true,
      result: {
        type: 'availability',
        agents: [
          { agent: 'claude', state: 'available', chatProgram: 'available' },
          { agent: 'codex', state: 'available', chatProgram: 'available' }
        ]
      },
      _meta: {}
    })

    await Promise.all([first, second])
    // Microtask releases the last holder after settlement.
    await Promise.resolve()

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(detectAgents).toHaveBeenCalledTimes(1)
    expect(detectAgents.mock.calls[0]?.[0]).not.toMatchObject({ wakeWslDistro: true })
    expect(readDetectedAgentsForWorktree(useAppStore.getState(), worktree.id)).toEqual([
      'claude',
      'codex'
    ])
    const snapshot = readHostStructuredAgentAvailability(LOCAL_EXECUTION_HOST_ID, null, undefined)
    expect(snapshot.state).toBe('received')

    // Once warm, repeating warmup is a no-op with zero new subscriptions or probes.
    await warmNewTabAgentMenuData(worktree.id)
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(detectAgents).toHaveBeenCalledTimes(1)
  })

  it('never wakes or re-probes a stopped WSL distro during background warmup', async () => {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/warmup-wsl`, repoId: TEST_REPO.id })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      activeWorktreeId: worktree.id,
      settings: {
        ...getDefaultSettings('/synthetic'),
        nativeChatProviders: {}
      }
    })
    setLocalRuntimeCapabilitiesForTests([])

    const detectAgents = vi.fn(async (): Promise<string[]> => {
      throw new Error(wslDistroStoppedMessage('Ubuntu'))
    })
    vi.stubGlobal('api', { preflight: { detectAgents } })

    await useAppStore.getState().ensureDetectedAgents(worktree.id)
    expect(useAppStore.getState().readLocalAgentInventoryRefusal(worktree.id)).toBe('stopped')
    detectAgents.mockClear()

    await warmNewTabAgentMenuData(worktree.id)
    expect(detectAgents).not.toHaveBeenCalled()
  })

  it('swallows errors when window.api is minimal in test environments', async () => {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/warmup-minimal`, repoId: TEST_REPO.id })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      activeWorktreeId: worktree.id,
      settings: { ...getDefaultSettings('/synthetic'), nativeChatProviders: {} }
    })
    vi.stubGlobal('api', { ui: {} })

    await expect(warmNewTabAgentMenuData(worktree.id)).resolves.toBeUndefined()
  })
})
