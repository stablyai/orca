import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { runtimeOwnedRepoState } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  connectedRuntimeStatus,
  publicRuntimeEnvironment
} from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { launchAgentSessionContinuation } from './launch-agent-session-continuation'

const { capabilities, supports } = vi.hoisted(() => ({ capabilities: vi.fn(), supports: vi.fn() }))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapabilities: capabilities,
  runtimeEnvironmentSupportsCapability: supports
}))
vi.mock('../inventory/host-chat-program-acquisition', () => ({
  acquireAgentLaunchChoices: async () => ({ detected: ['codex'], offered: ['codex'] })
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: () => true
}))
vi.mock('@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: async () => {}
}))

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  ['lost during preparation', false, 0],
  ['lost during negotiation', false, 0],
  ['still available', true, 1]
] as const)(
  'settles a paired handoff only after terminal creation when the destination is %s',
  async (destination, expectedStarted, expectedTerminals) => {
    const worktreeId = 'repo::/repo'
    const worktree = makeWorktree({
      id: worktreeId,
      repoId: 'repo',
      path: '/repo',
      hostId: 'runtime:host'
    })
    useAppStore.setState(
      runtimeOwnedRepoState('host', 'repo', '/repo', {
        worktreesByRepo: { repo: [worktree] }
      })
    )
    const state = useAppStore.getState()
    state.setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'host' })])
    const entry = connectedRuntimeStatus('runtime', 1)
    if (entry.status) {
      entry.status.hostPlatform = 'linux'
    }
    state.setRuntimeEnvironmentStatus('host', entry)
    let available = true
    capabilities.mockImplementation(async () => {
      if (destination === 'lost during preparation') {
        available = false
      }
      return [true, true]
    })
    supports.mockImplementation(async () => {
      if (destination === 'lost during negotiation') {
        available = false
      }
      return true
    })
    let terminals = 0
    const call = async ({ method }: { method: string }) => {
      if (method === 'status.get') {
        return { ok: true, result: entry.status }
      }
      if (method === 'terminal.createAgentSession' || method === 'session.tabs.createTerminal') {
        terminals++
      }
      return { ok: true, result: { terminal: {} } }
    }
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
    const started = await launchAgentSessionContinuation({
      agent: 'codex',
      prompt: 'Continue the previous session.',
      worktreeId,
      launchChoice: { agent: 'codex', route: 'terminal-tui', executionHostId: 'runtime:host' },
      launchSource: 'sidebar',
      validateDestination: () => available
    })
    expect(available).toBe(expectedStarted)
    expect(started).toBe(expectedStarted)
    expect(terminals).toBe(expectedTerminals)
  }
)
