// A captured window call to a relayed WSL host says it is a person's (wake) only when a click or
// key on that host just came: main sends an unmarked call to a host listed idle idle-passive.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

const { gesture } = vi.hoisted(() => ({ gesture: vi.fn(() => false) }))
vi.mock('../../rpc/calls/runtime-rpc-background-read', () => ({
  hasRecentUserGestureFor: gesture
}))
vi.mock('../../rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => 3
}))

const { captureRuntimeEnvironmentCall } = await import('./web-runtime-session-environment')

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const call = vi.fn(async (_args: Record<string, unknown>) => ({ ok: true }))

beforeEach(() => {
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  call.mockClear()
  gesture.mockReset()
  gesture.mockReturnValue(false)
})

it('marks a relayed host call wake when the person just acted on that host', async () => {
  gesture.mockReturnValue(true)
  await captureRuntimeEnvironmentCall(relayedId)({ method: 'terminal.create' })
  expect(call).toHaveBeenCalledWith(expect.objectContaining({ selector: relayedId, wake: true }))
})

it('keeps the person’s act when the call goes out after the gesture has passed', async () => {
  gesture.mockReturnValueOnce(true).mockReturnValue(false)
  const send = captureRuntimeEnvironmentCall(relayedId)
  await send({ method: 'session.tabs.move' })
  expect(call).toHaveBeenCalledWith(expect.objectContaining({ wake: true }))
})

it('leaves a call captured before any gesture unmarked, though one came since', async () => {
  const send = captureRuntimeEnvironmentCall(relayedId)
  gesture.mockReturnValue(true)
  await send({ method: 'session.tabs.snapshot' })
  expect(call.mock.calls[0]?.[0]).not.toHaveProperty('wake')
})

it('leaves an automatic call to a relayed host unmarked', async () => {
  await captureRuntimeEnvironmentCall(relayedId)({ method: 'session.tabs.snapshot' })
  expect(call).toHaveBeenCalledOnce()
  expect(call.mock.calls[0]?.[0]).not.toHaveProperty('wake')
})

it('never marks a call to any other host, gesture or not', async () => {
  gesture.mockReturnValue(true)
  await captureRuntimeEnvironmentCall('windows')({ method: 'terminal.create' })
  expect(call.mock.calls[0]?.[0]).not.toHaveProperty('wake')
  expect(gesture).not.toHaveBeenCalled()
})
