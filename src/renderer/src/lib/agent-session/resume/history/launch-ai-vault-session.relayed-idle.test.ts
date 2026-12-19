// A vault resume (a launch, a drop, a fork) is a person's act: on a relayed WSL host its machine
// stopped idle it wakes the host and resumes there, instead of failing as unreachable.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const { create, rpc } = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn() }))
vi.mock('@/runtime/hosted-terminals/creation/web-runtime-terminal-create-operation', () => ({
  createWebRuntimeSessionTerminalResult: create
}))
vi.mock('@/runtime/hosted-terminals/creation/web-runtime-terminal-create-failure-notice', () => ({
  notifyWebRuntimeTerminalCreateFailure: vi.fn()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  // The woken host's machine lists it awake again.
  refreshRelayedWslHostsFresh: async () => setRelayedWslHosts([host]),
  relistRelayedWslHostAfterRefusal: () => null
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getKnownExecutionHostIdForWorktree: () => null,
  runtimeEnvironmentIdOrLocalUnlessTwin: () => relayedId
}))
vi.mock('@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  isWebRuntimeSessionActive: () => true
}))
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const { launchAiVaultSessionInNewTab } = await import('./launch-ai-vault-session')

const host: RelayedWslHostView = {
  environmentId: relayedId,
  pairedEnvironmentId: 'windows',
  pairedName: 'hostbox',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}
const machineStatus: RuntimeStatus = {
  runtimeId: 'windows-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}

afterEach(() => {
  setRelayedWslHosts([])
  rpc.mockReset()
  create.mockReset()
  toastError.mockReset()
})

function asleepOnLiveMachine(): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
  useAppStore
    .getState()
    .setRuntimeEnvironmentStatus('windows', { status: machineStatus, checkedAt: 1 })
  setRelayedWslHosts([{ ...host, relay: 'unavailable', idle: true }])
}

it('wakes a relayed host asleep on its machine, then resumes the session there', async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
  useAppStore
    .getState()
    .setRuntimeEnvironmentStatus('windows', { status: machineStatus, checkedAt: 1 })
  setRelayedWslHosts([{ ...host, relay: 'unavailable', idle: true }])
  rpc.mockResolvedValue({})
  create.mockResolvedValue({ outcome: { status: 'created' }, hostTabId: null })

  const result = launchAiVaultSessionInNewTab({
    agent: 'claude',
    worktreeId: 'repo::/w',
    command: 'claude --resume s1'
  })
  if (result.tabId !== null) {
    throw new Error('expected a runtime launch')
  }
  await expect(result.runtimeLaunch).resolves.toMatchObject({ status: 'created' })
  expect(rpc).toHaveBeenCalledWith(
    { kind: 'environment', environmentId: relayedId },
    'ui.get',
    undefined,
    expect.objectContaining({ wake: true })
  )
  expect(create).toHaveBeenCalledOnce()
})

it('leaves telling a failed wake to its caller, so the person sees one toast', async () => {
  asleepOnLiveMachine()
  rpc.mockRejectedValue(new Error('unreachable'))

  const result = launchAiVaultSessionInNewTab({
    agent: 'claude',
    worktreeId: 'repo::/w',
    command: 'claude --resume s1'
  })
  if (result.tabId !== null) {
    throw new Error('expected a runtime launch')
  }
  // The vault caller toasts this message; nothing on the way may toast its own.
  await expect(result.runtimeLaunch).resolves.toEqual({
    status: 'failed',
    message: 'Couldn’t wake Ubuntu on hostbox. Check it in Quibo on hostbox.'
  })
  expect(toastError).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})
