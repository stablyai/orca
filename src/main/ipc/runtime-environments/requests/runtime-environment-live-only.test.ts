import { expect, it, vi } from 'vitest'
import { callPairedRuntimeEnvironment } from './runtime-environment-transport-routing'
const { prepare, wake, request, snapshot } = vi.hoisted(() => ({
  prepare: vi.fn(),
  wake: vi.fn(),
  request: vi.fn(),
  snapshot: vi.fn()
}))
vi.mock('./runtime-environment-request-preparation', () => ({
  prepareFencedRuntimeRequest: prepare
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  wakeIdleStoppedWslHost: wake
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => ({ id: 'a', runtimeId: 'r', pairingRevision: 1 })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', () => ({
  getPreferredPairedRuntimeConnection: () => ({})
}))
vi.mock('../connections/runtime-environment-connection-caches', () => ({
  sharedControlConnections: new Map([['a', { pairingKey: 'key', connection: { request } }]])
}))
vi.mock('../connections/runtime-environment-capability-evidence', () => ({
  runtimeEnvironmentConnectionPairingKey: () => 'key'
}))
vi.mock('../connections/runtime-environment-verified-runtime', () => ({
  verifiedSocket: () => ({ runtimeId: 'r', socketGeneration: 1 })
}))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: snapshot
}))
vi.mock('../shared-host-folder-scope', () => ({ prepareSharedHostOutboundParams: () => ({}) }))
const live = {
  verification: 'verified',
  transport: 'ready',
  pairingRevision: 1,
  status: { runtimeId: 'r', graphStatus: 'ready' }
}
const invoke = () =>
  callPairedRuntimeEnvironment('/tmp', 'a', 'agentCliUpdate.autoPlan', {}, 120000, 1, undefined, {
    liveOnly: () => true,
    background: true,
    expectedEnvironmentRuntimeId: 'r'
  })
it('never prepares a tunnel or wakes WSL for unavailable, disconnected or unverified hosts', async () => {
  for (const change of [
    { transport: 'unknown' },
    { remoteControl: { state: 'closed' } },
    { verification: 'checking' },
    { pairingRevision: 2 },
    { status: { runtimeId: 'other' } }
  ]) {
    snapshot.mockReturnValue({ ...live, ...change })
    await expect(invoke()).rejects.toThrow('Live runtime unavailable')
  }
  expect(prepare).not.toHaveBeenCalled()
  expect(wake).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})
it('rechecks immediately before the passive send', async () => {
  snapshot.mockReturnValue(live)
  request.mockImplementation((_method, _params, _ms, _envelope, _signal, options) => {
    expect(options.idlePassive).toBe(true)
    snapshot.mockReturnValue(null)
    options.beforeSend()
  })
  await expect(invoke()).rejects.toThrow('Live runtime unavailable')
})
