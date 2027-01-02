import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_EXPERIMENTAL_SETTINGS } from '#shared/settings/default-experimental-settings'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { ensureFederationLiveness } from './lease/runtime-federation-leases'
import { WORKER_FLEET_ENV, workerFleetOn } from './worker-fleet-switch'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('worker fleet switch', () => {
  it('is off by default and on by its setting or the serve env', () => {
    const off = { [WORKER_FLEET_ENV]: undefined }
    expect(workerFleetOn(() => DEFAULT_EXPERIMENTAL_SETTINGS, off)).toBe(false)
    expect(workerFleetOn(() => ({ experimentalWorkerFleet: true }), off)).toBe(true)
    expect(workerFleetOn(() => undefined, { [WORKER_FLEET_ENV]: '1' })).toBe(true)
  })

  it('off, an --on start runs no lease monitor, wake freeze or auto-resume', async () => {
    vi.stubEnv(WORKER_FLEET_ENV, '')
    vi.useFakeTimers()
    const touched: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a runtime that throws on any use but its settings; the off path reads only those.
    const runtime = new Proxy(
      {
        parts: {
          host: { requireStore: () => ({ getSettings: () => DEFAULT_EXPERIMENTAL_SETTINGS }) }
        }
      },
      {
        get(target, key) {
          if (key === 'parts') {
            return target.parts
          }
          touched.push(String(key))
          return () => {
            throw new Error(`touched ${String(key)}`)
          }
        }
      }
    ) as unknown as OrcaRuntimeService
    const transport = vi.fn(() => null)

    expect(() => ensureFederationLiveness(runtime, transport)).not.toThrow()
    // The lease probe would run on a 0 ms timer, the wake freeze on its own clock.
    await vi.runAllTimersAsync()

    expect(touched).toEqual([])
    expect(transport).not.toHaveBeenCalled()
  })
})
