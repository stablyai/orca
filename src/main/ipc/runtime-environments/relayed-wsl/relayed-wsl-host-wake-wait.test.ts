// A person's call to a relayed WSL host waits through the host's wake (20-25 s), listed idle or
// not, and outlasting even that is answered in words. Only a person's call waits longer (E9).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../shared/remote-runtime/remote-runtime-client-error-classification'

const { sent, timesOut, failure } = vi.hoisted(() => {
  // Any other failure the machine's socket throws.
  const failure: { value: Error | null } = { value: null }
  return {
    sent: new Array<{ method: string; timeoutMs: number; responseTimeoutMs?: number }>(),
    timesOut: { value: false },
    failure
  }
})

vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: () => ({
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
}))
vi.mock('../connections/runtime-environment-relay-link', () => ({ clearRelayDialHolds: () => {} }))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => ({
    id,
    name: 'Windows',
    pairingRevision: 3,
    runtimeId: 'windows-runtime'
  })
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({})
}))
vi.mock('./relayed-wsl-host-connection', () => ({
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      _params: unknown,
      timeoutMs: number,
      _envelope: unknown,
      _signal: unknown,
      options?: { responseTimeoutMs?: number }
    ) => {
      sent.push({ method, timeoutMs, responseTimeoutMs: options?.responseTimeoutMs })
      if (failure.value) {
        throw failure.value
      }
      if (timesOut.value) {
        throw new RemoteRuntimeClientError(
          'runtime_timeout',
          'Timed out waiting for the remote Orca runtime to respond.'
        )
      }
      return { id: 'r', ok: true, result: {}, _meta: { runtimeId: 'windows-runtime' } }
    }
  })
}))

const { callRelayedWslHost, connectRelayedWslHost } = await import('./relayed-wsl-host-calls')
const { noteRelayedWslHostsListed, clearRelayedWslHostIdleMarksForTests } =
  await import('./relayed-wsl-host-idle-marks')

const target = { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl:Ubuntu' }
const listIdle = (): void =>
  noteRelayedWslHostsListed('windows', [
    {
      environmentId: toRelayedWslHostEnvironmentId(target),
      pairedEnvironmentId: 'windows',
      pairedName: 'Windows',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'unavailable',
      idle: true
    }
  ])
const call = (extra: { wake?: boolean; background?: boolean; responseTimeoutMs?: number } = {}) =>
  callRelayedWslHost('/tmp', target, { method: 'files.stat', timeoutMs: 15_000, ...extra })

beforeEach(() => {
  clearRelayedWslHostIdleMarksForTests()
  sent.length = 0
  timesOut.value = false
  failure.value = null
})
afterEach(clearRelayedWslHostIdleMarksForTests)

describe('a call to a relayed WSL host its machine lists idle', () => {
  it('waits through the wake for a person’s call', async () => {
    listIdle()
    await call({ wake: true, responseTimeoutMs: 15_000 })
    expect(sent).toEqual([{ method: 'files.stat', timeoutMs: 60_000, responseTimeoutMs: 60_000 }])
  })

  it('waits through the wake once for a person’s status read, as an explorer drop’s probe', async () => {
    listIdle()
    timesOut.value = true
    // A hung machine: neither read answers; the status read's answer is the drop's, in words.
    const answer = await callRelayedWslHost('/tmp', target, {
      method: 'status.get',
      timeoutMs: 15_000,
      wake: true
    })
    expect(sent.map(({ method, timeoutMs }) => [method, timeoutMs])).toEqual([
      ['ui.get', 60_000],
      ['status.get', 15_000]
    ])
    expect(answer).toMatchObject({ ok: false, error: { code: 'runtime_timeout' } })
    expect(answer.ok ? '' : answer.error.message).toContain('still starting')
  })

  it('keeps its own budget for a call nobody asked for, or a poll', async () => {
    listIdle()
    await call()
    await call({ wake: true, background: true })
    expect(sent.map(({ timeoutMs }) => timeoutMs)).toEqual([15_000, 15_000])
  })

  it('waits through the wake before the machine has listed the host, or since it stopped it', async () => {
    // No idle mark: the host may still be asleep, and a person's call may wake it.
    await call({ wake: true })
    expect(sent.map(({ timeoutMs }) => timeoutMs)).toEqual([60_000])
  })

  it('says a listed-idle host is still starting, keeping the timeout every caller recovers from', async () => {
    listIdle()
    timesOut.value = true
    const response = await call({ wake: true })
    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'runtime_timeout',
        message: 'The WSL host on Windows is still starting. Try again in a moment.'
      }
    })
    const error = response.ok ? null : response.error
    expect(isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))).toBe(
      true
    )
  })

  it('leaves a person’s timeout on a host that was up as it was: no “still starting”', async () => {
    timesOut.value = true
    const failure = await call({ wake: true }).catch((error: unknown) => error)
    expect(failure).toMatchObject({
      code: 'runtime_timeout',
      message: 'Timed out waiting for the remote Orca runtime to respond.'
    })
    expect(isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(failure))).toBe(
      true
    )
  })

  it('gives Connect’s waking read the wake budget, and its status read only its own', async () => {
    listIdle()
    timesOut.value = true
    // A hung machine: both reads time out; the status read's is Connect's answer.
    await connectRelayedWslHost('/tmp', target, 15_000).catch(() => undefined)
    expect(sent.map(({ method, timeoutMs }) => [method, timeoutMs])).toEqual([
      ['ui.get', 60_000],
      ['status.get', 15_000]
    ])
  })

  it('passes any other failure of a person’s call through, without “still starting”', async () => {
    listIdle()
    failure.value = new RemoteRuntimeClientError('remote_runtime_unavailable', 'Closed.')
    await expect(call({ wake: true })).rejects.toMatchObject({
      code: 'remote_runtime_unavailable',
      message: 'Closed.'
    })
  })

  it('leaves a poll’s timeout as it was', async () => {
    listIdle()
    timesOut.value = true
    await expect(call({ background: true })).rejects.toThrow('Timed out waiting')
  })
})
