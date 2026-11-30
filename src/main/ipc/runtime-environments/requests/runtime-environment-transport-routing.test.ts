import { describe, expect, it, vi } from 'vitest'
import { PAIRING_OFFER_VERSION } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { createEnvironmentFromPairingOffer } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { callRuntimeEnvironment } from './runtime-environment-transport-routing'

const { resolveEnvironment, prepare, delivered } = vi.hoisted(() => ({
  resolveEnvironment: vi.fn(),
  prepare: vi.fn(),
  delivered: [] as unknown[]
}))

vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  prepareManagedRuntimeRequest: prepare
}))
vi.mock('../status/runtime-environment-status-probe', () => ({}))
vi.mock('./runtime-environment-support-routing', () => ({ shouldRouteCallBySupport: () => false }))
vi.mock('./runtime-environment-runtime-pinned-send', () => ({}))
vi.mock('./runtime-environment-subscription-routing', () => ({}))
vi.mock('./runtime-environment-usage-response', () => ({
  markEnvironmentUsedFromResponse: () => {},
  shouldUseCachedRequestConnection: () => false
}))
vi.mock('./runtime-environment-abortable-requests', () => ({
  sendRemoteRuntimeRequestAbortable: async (
    _connection: unknown,
    _method: string,
    params: unknown
  ) => {
    delivered.push(params)
    return { id: 'answer', ok: true, result: params, _meta: { runtimeId: 'server' } }
  }
}))

describe('remote request cancellation during preparation', () => {
  it.each([
    new DOMException('Caller stopped', 'AbortError'),
    new DOMException('Deadline expired', 'TimeoutError'),
    new RemoteRuntimeClientError('runtime_timeout', 'Relay deadline expired')
  ])(
    'preserves $name and releases active queue slots before preparation returns',
    async (reason) => {
      const environment = createEnvironmentFromPairingOffer({
        id: `server-${reason.name}`,
        name: 'Box',
        now: 1,
        offer: {
          v: PAIRING_OFFER_VERSION,
          endpoint: 'ws://localhost:8080',
          deviceToken: 'test-token',
          publicKeyB64: 'a2V5'
        }
      })
      const prepared = { environment, before: environment, wokenPairingRevision: null }
      const pending = Promise.withResolvers<typeof prepared>()
      const entered = Promise.withResolvers<void>()
      const controller = new AbortController()
      resolveEnvironment.mockResolvedValue(environment)
      delivered.length = 0
      const preparing: AbortSignal[] = []
      prepare.mockImplementation((_path, _id, _options, _method, signal: AbortSignal) => {
        preparing.push(signal)
        if (preparing.length === 8) {
          entered.resolve()
        }
        return pending.promise
      })
      const call = (params: string, signal?: AbortSignal) =>
        callRuntimeEnvironment(
          '/unused',
          environment.id,
          'orchestration.peerMailPull',
          params,
          undefined,
          undefined,
          undefined,
          { signal }
        )
      let results: PromiseSettledResult<Awaited<ReturnType<typeof call>>>[] | undefined
      const outcomes = Promise.allSettled(
        Array.from({ length: 8 }, () => call('retired', controller.signal))
      ).then((settled) => {
        results = settled
        return settled
      })
      let next: Promise<unknown> | undefined
      try {
        await entered.promise
        prepare.mockResolvedValue(prepared)
        next = call('successor')
        controller.abort(reason)
        expect(preparing.map((signal) => signal.reason)).toEqual(Array(8).fill(reason))
        await vi.waitFor(() => expect(results).toHaveLength(8))
        for (const result of results ?? []) {
          expect(result).toStrictEqual({ status: 'rejected', reason })
          if (result.status === 'rejected') {
            expect(result.reason).toBe(reason)
          }
        }
        await expect(next).resolves.toMatchObject({ ok: true, result: 'successor' })
      } finally {
        pending.resolve(prepared)
        await outcomes
        await next
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(delivered).toEqual(['successor'])
    }
  )
})
