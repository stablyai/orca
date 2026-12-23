import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { runtimeOwnedRepoState } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { AGENT_SESSION_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  connectedRuntimeStatus,
  publicRuntimeEnvironment
} from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { launchAgentSessionContinuation } from './launch-agent-session-continuation'
import { launchAgentInWebHostTab } from '../new-tab/launch-agent-web-host-tab'

const { capabilities, supports } = vi.hoisted(() => ({ capabilities: vi.fn(), supports: vi.fn() }))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapabilities: capabilities,
  runtimeEnvironmentSupportsCapability: supports
}))
vi.mock(
  import('@/runtime/agent-launch-settings/agent-launch-settings-transport'),
  async (importOriginal) => ({
    ...(await importOriginal()),
    readHostAgentStartupSettings: async () => ({})
  })
)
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
  ['cancelled before dispatch', false, 0],
  ['cancelled after dispatch', 'context-not-sent', 1, true],
  ['lost after creation', 'context-not-sent', 1],
  ['lost after a dropped request', 'unconfirmed', 0],
  ['lost after a dropped request on an older host', 'unconfirmed', 0],
  ['lost after a dropped reply on an older host', 'unconfirmed', 1],
  ['available after a dropped request', true, 1],
  ['available after a replayed retry', 'context-not-sent', 1],
  ['available after a dropped request and final lost response', 'unconfirmed', 1, true],
  ['available after lookup following two lost replies', 'context-not-sent', 1, true],
  ['available with two lost replies on an older host', 'unconfirmed', 1],
  ['available with a lost legacy response', 'unconfirmed', 1],
  ['available with runtime_timeout', 'unconfirmed', 1, true],
  ['available with legacy remote_runtime_unavailable', 'unconfirmed', 1],
  ['available with agent_session_operation_unknown', 'unconfirmed', 1, true],
  ['available with a masked create', 'unconfirmed', 1, true],
  ['available after lookup of masked create', 'context-not-sent', 1, true],
  ['available after lookup of unknown create', 'context-not-sent', 1, true],
  ['available after lookup of unknown create following reply loss', 'context-not-sent', 1, true],
  ['available with unknown create following reply loss', 'unconfirmed', 1, true],
  ['available after lookup of malformed identity', 'context-not-sent', 1, true],
  ['available with malformed identity', 'unconfirmed', 1, true],
  ['available after a dropped request and malformed identity', 'unconfirmed', 1, true],
  ['available with malformed legacy identity', 'unconfirmed', 1],
  ['available with unknown create on an older host', 'unconfirmed', 1],
  ['available with unsupported lookup', 'unconfirmed', 1, true],
  ['available but disconnected before dispatch', false, 0],
  ['available but disconnected before retry', 'unconfirmed', 1],
  ['available but unauthorized before retry', 'unconfirmed', 1],
  ['available but account preparation failed before dispatch', false, 0],
  ['available but account preparation failed before retry', 'unconfirmed', 1],
  ['available with invalid response after dispatch', 'unconfirmed', 1, true],
  ['available but re-paired before retry', 'unconfirmed', 1],
  ['available with masked admission before retry', 'unconfirmed', 1],
  ['available with masked refusal', false, 0],
  ['available but timed out before dispatch', false, 0],
  ['available but timed out before retry', 'unconfirmed', 1, true],
  ['available after lookup when timed out before retry', 'context-not-sent', 1, true],
  ['available but rejected on retry', false, 0],
  ['available but refused', false, 0],
  ['available without a launch handle', 'context-not-sent', 1],
  ['still available', true, 1]
] as const)(
  'settles a paired handoff only after terminal creation when the destination is %s',
  async (destination, expectedStarted, expectedTerminals, expectRecovery: boolean = false) => {
    const worktreeId = 'repo::/repo'
    const worktree = makeWorktree({
      id: worktreeId,
      repoId: 'repo',
      path: '/repo',
      branch: '', // A detached worktree keeps activation from scheduling a background PR lookup.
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
    const controller = new AbortController()
    capabilities.mockImplementation(async () => {
      if (destination === 'lost during preparation') {
        available = false
      }
      return [true, true]
    })
    const olderHost = destination.endsWith('older host')
    supports.mockImplementation(async (_environmentId, capability) => {
      if (capability === AGENT_SESSION_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY) {
        return !olderHost
      }
      if (destination === 'lost during negotiation') {
        available = false
      }
      if (destination === 'cancelled before dispatch') {
        controller.abort()
      }
      return true
    })
    const terminals = new Set<string>()
    let recovered = false
    let firstRevision: number | undefined
    let dropped = false
    const call = async ({
      method,
      expectedEnvironmentPairingRevision,
      params
    }: {
      expectedEnvironmentPairingRevision?: number
      method: string
      params: { clientOperationId: string; clientOperationReplayOnly?: true }
    }) => {
      if (method === 'status.get') {
        return { ok: true, result: entry.status }
      }
      if (method === 'terminal.createAgentSession') {
        if (destination.endsWith('before retry') && !terminals.size) {
          firstRevision = expectedEnvironmentPairingRevision
          terminals.add(params.clientOperationId)
          throw new Error('Lost create response')
        }
        if (destination === 'available but rejected on retry') {
          if (dropped) {
            return { ok: false, error: { code: 'permission_denied', message: 'Refused' } }
          }
          dropped = true
          throw new Error('Lost create request')
        }
        if (destination.includes('re-paired')) {
          return {
            ok: false,
            error: { code: 'runtime_environment_changed', message: 'Pairing changed' }
          }
        }
        if (destination.includes('masked admission') || destination.includes('masked refusal')) {
          return {
            ok: false,
            error: {
              code: 'runtime_manually_disconnected',
              message: 'Disconnected',
              ...(destination.includes('masked refusal')
                ? { data: { createUnconfirmed: false } }
                : {})
            }
          }
        }
        if (destination.includes('account preparation failed')) {
          return {
            ok: false,
            error: { code: 'account_preparation_failed', message: 'Preparation failed' }
          }
        }
        if (destination.includes('unauthorized before')) {
          return { ok: false, error: { code: 'unauthorized', message: 'Denied' } }
        }
        if (
          destination.includes('disconnected before') ||
          (destination.includes('timed out before') && !params.clientOperationReplayOnly)
        ) {
          return {
            ok: false,
            error: {
              code: destination.includes('timed out')
                ? 'runtime_timeout'
                : 'runtime_manually_disconnected',
              message: 'Disconnected',
              data: { notDispatched: true }
            }
          }
        }
        if (destination.includes('legacy') || destination.includes('refused')) {
          const code = destination.includes('legacy') ? 'method_not_found' : 'permission_denied'
          return { ok: false, error: { code, message: code } }
        }
        if (!dropped && destination.includes('dropped request')) {
          dropped = true
          available = !destination.startsWith('lost')
          throw new Error('Lost create request')
        }
        const id = params.clientOperationId
        if (!terminals.size) {
          firstRevision = expectedEnvironmentPairingRevision
        }
        recovered =
          Boolean(id) &&
          terminals.has(id) &&
          params.clientOperationReplayOnly === true &&
          firstRevision === expectedEnvironmentPairingRevision
        if (destination === 'available after a replayed retry' && !terminals.has(id)) {
          terminals.add(id)
          throw new Error('Lost create reply')
        }
        if (
          (recovered && destination.includes('after lookup')) ||
          destination === 'available after a replayed retry'
        ) {
          return {
            ok: true,
            result: {
              terminal: { tabId: 'target', handle: 'term_original' },
              disposition: 'replayed'
            }
          }
        }
        if (recovered && destination.includes('unsupported lookup')) {
          return { ok: false, error: { code: 'method_not_found', message: 'Unsupported' } }
        }
        if (!olderHost && params.clientOperationReplayOnly && !recovered) {
          return {
            ok: false,
            error: { code: 'agent_session_operation_unknown', message: 'Unknown' }
          }
        }
        terminals.add(id)
        if (destination.includes('two lost replies') && !params.clientOperationReplayOnly) {
          throw new Error('Lost create reply')
        }
        if (!dropped && destination.endsWith('following reply loss')) {
          dropped = true
          throw new Error('Lost first create reply')
        }
        if (destination.includes('malformed identity')) {
          return { ok: true, result: { terminal: { tabId: 42 } } }
        }
        if (destination === 'available with invalid response after dispatch') {
          return {
            ok: false,
            error: {
              code: 'invalid_runtime_response',
              message: 'Invalid reply',
              data: { createUnconfirmed: true }
            }
          }
        }
        if (
          destination.includes('unknown create') ||
          destination.includes('unsupported lookup') ||
          destination === 'available but timed out before retry'
        ) {
          return {
            ok: false,
            error: { code: 'agent_session_operation_unknown', message: 'Unknown' }
          }
        }
        if (destination.includes('masked create')) {
          return {
            ok: false,
            error: {
              code: 'runtime_manually_disconnected',
              message: 'Disconnected',
              data: { createUnconfirmed: true }
            }
          }
        }
        if (destination === 'lost after creation') {
          available = false
        }
        if (destination.includes('final lost response')) {
          throw new Error('Lost final response')
        }
        if (destination.includes('dropped reply') && !recovered) {
          available = false
          throw new Error('Lost create response')
        }
        if (destination === 'cancelled after dispatch' && !controller.signal.aborted) {
          controller.abort()
          throw new Error('Lost create response')
        }
      } else if (method === 'session.tabs.createTerminal') {
        terminals.add('legacy')
        if (destination.includes('lost legacy response')) {
          throw new Error('Lost legacy response')
        }
      }
      const code = [
        'runtime_timeout',
        'remote_runtime_unavailable',
        'agent_session_operation_unknown'
      ].find((value) => destination.endsWith(value))
      if (terminals.size && code) {
        return { ok: false, error: { code, message: code } }
      }
      const terminal =
        destination === 'available without a launch handle'
          ? { tabId: 'target' }
          : { handle: 'term_new' }
      return { ok: true, result: { terminal, disposition: 'created' } }
    }
    vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
    const started = await launchAgentSessionContinuation({
      agent: 'codex',
      prompt: 'Continue the previous session.',
      worktreeId,
      launchChoice: { agent: 'codex', route: 'terminal-tui', executionHostId: 'runtime:host' },
      launchSource: 'sidebar',
      signal: controller.signal,
      validateDestination: () => available
    })
    expect(available).toBe(!destination.startsWith('lost'))
    expect(controller.signal.aborted).toBe(destination.startsWith('cancelled'))
    expect(started).toBe(expectedStarted)
    expect(terminals.size).toBe(expectedTerminals)
    expect(recovered).toBe(expectRecovery)
    expect(
      useAppStore.getState().nativeChatLaunchPromptByTabId['web-terminal-target']
    ).toBeUndefined()
  }
)

it('cancels a paired launch when the host runtime changes during preparation', async () => {
  const worktreeId = 'repo::/repo'
  const worktree = makeWorktree({
    id: worktreeId,
    repoId: 'repo',
    path: '/repo',
    branch: '',
    hostId: 'runtime:host'
  })
  useAppStore.setState(
    runtimeOwnedRepoState('host', 'repo', '/repo', {
      worktreesByRepo: { repo: [worktree] }
    })
  )
  const state = useAppStore.getState()
  state.setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'host' })])
  const initial = connectedRuntimeStatus('runtime-a', 1)
  if (initial.status) {
    initial.status.hostPlatform = 'linux'
  }
  state.setRuntimeEnvironmentStatus('host', initial)

  capabilities.mockImplementation(async () => {
    const replacement = connectedRuntimeStatus('runtime-b', 1)
    if (replacement.status) {
      replacement.status.hostPlatform = 'linux'
    }
    state.setRuntimeEnvironmentStatus('host', replacement)
    return [true, true]
  })
  supports.mockResolvedValue(true)
  let creates = 0
  const call = async ({ method }: { method: string }) => {
    if (method === 'terminal.createAgentSession') {
      creates += 1
      return { ok: true, result: { terminal: { handle: 'term-new' } } }
    }
    return { ok: true, result: {} }
  }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })

  const started = await launchAgentSessionContinuation({
    agent: 'codex',
    prompt: 'Continue the previous session.',
    worktreeId,
    launchChoice: { agent: 'codex', route: 'terminal-tui', executionHostId: 'runtime:host' },
    launchSource: 'sidebar',
    validateDestination: () => true
  })

  expect(started).toBe(false)
  expect(creates).toBe(0)
})

it('keeps a native prompt delivered when the runtime changes after create dispatch', async () => {
  const worktreeId = 'repo::/repo'
  const worktree = makeWorktree({
    id: worktreeId,
    repoId: 'repo',
    path: '/repo',
    branch: '',
    hostId: 'runtime:host'
  })
  useAppStore.setState(
    runtimeOwnedRepoState('host', 'repo', '/repo', {
      worktreesByRepo: { repo: [worktree] }
    })
  )
  const state = useAppStore.getState()
  state.setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'host' })])
  const initial = connectedRuntimeStatus('runtime-a', 1)
  if (initial.status) {
    initial.status.hostPlatform = 'linux'
  }
  state.setRuntimeEnvironmentStatus('host', initial)
  capabilities.mockResolvedValue([true, true])
  supports.mockResolvedValue(true)
  const handoffReceipt = {
    createUnconfirmed: false,
    contextNotSent: false,
    draftPending: false,
    hostChangedDuringLaunch: false
  }
  const call = async ({ method }: { method: string }) => {
    if (method === 'terminal.createAgentSession') {
      const replacement = connectedRuntimeStatus('runtime-b', 1)
      if (replacement.status) {
        replacement.status.hostPlatform = 'linux'
      }
      state.setRuntimeEnvironmentStatus('host', replacement)
      return { ok: true, result: { terminal: { tabId: 'target' }, disposition: 'created' } }
    }
    return { ok: true, result: {} }
  }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })

  const result = await launchAgentInWebHostTab({
    agent: 'claude',
    worktreeId,
    environmentId: 'host',
    prompt: 'Continue the previous session.',
    promptDelivery: 'draft',
    launchPlatform: 'linux',
    handoffReceipt
  })
  expect(result.delivered).toBe(true)
  expect(result.failureNotified).toBe(false)
  expect(handoffReceipt.hostChangedDuringLaunch).toBe(true)
})
