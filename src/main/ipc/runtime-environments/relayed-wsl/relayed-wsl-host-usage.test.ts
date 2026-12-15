// A relayed stream's answers carry its WSL host's runtime id; recording that under the paired
// machine would flip the machine's saved runtime and fail its runtime-fenced calls.
import { expect, it, vi } from 'vitest'

const { recorded, opened } = vi.hoisted(() => {
  const usages: { environmentId: string; runtimeId: string }[] = []
  const streams: { onResponse: (response: unknown) => void }[] = []
  return { recorded: usages, opened: streams }
})
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: async () => ({ id: 'windows', name: 'Windows' })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({ endpoint: 'ws://127.0.0.1:1' })
}))
vi.mock('../connections/runtime-environment-relay-host-link', () => ({
  openRelayHostLink: () => {}
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: (
    _path: string,
    environmentId: string,
    usage: { runtimeId: string }
  ) => recorded.push({ environmentId, runtimeId: usage.runtimeId })
}))
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: async (
    _connection: unknown,
    _method: string,
    _params: unknown,
    _timeoutMs: number,
    callbacks: { onResponse: (response: unknown) => void }
  ) => {
    opened.push(callbacks)
    return { requestId: 'r', close: () => {}, sendBinary: () => true }
  }
}))
vi.mock('../relayed-wsl/relayed-wsl-host-calls', () => ({
  relayedWslHostRefusal: () => null,
  subscribeRelayedWslHost: async (
    _connection: unknown,
    _id: string,
    _host: string,
    stream: { callbacks: { onResponse: (response: unknown) => void } }
  ) => {
    opened.push(stream.callbacks)
    return { requestId: 'r', close: () => {}, sendBinary: () => true }
  }
}))

const { subscribeRuntimeEnvironment } =
  await import('../requests/runtime-environment-subscription-routing')

const answer = (runtimeId: string) => ({ id: 'r', ok: true, result: {}, _meta: { runtimeId } })
const callbacks = { onEvent: () => {}, onClose: () => {} }

it('records a relayed stream’s answer under no environment, and the machine’s own as before', async () => {
  await subscribeRuntimeEnvironment(
    '/data',
    'windows',
    'test.watch',
    null,
    5_000,
    callbacks,
    undefined,
    undefined,
    undefined,
    'runtime:wsl-ubuntu'
  )
  opened.at(-1)!.onResponse(answer('wsl-runtime'))
  expect(recorded).toEqual([])

  await subscribeRuntimeEnvironment('/data', 'windows', 'test.watch', null, 5_000, callbacks)
  opened.at(-1)!.onResponse(answer('windows-runtime'))
  expect(recorded).toEqual([{ environmentId: 'windows', runtimeId: 'windows-runtime' }])
})
