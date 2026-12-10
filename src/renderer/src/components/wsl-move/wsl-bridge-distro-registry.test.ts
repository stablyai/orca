// @vitest-environment happy-dom
// Focus re-reads the distro registry at most once per 15 s and joins a read under way, so an
// unregistered distro's card goes away without a restart and focus doesn't spawn a read each time.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslHostDistro } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

const distro = (name: string): WslHostDistro => ({
  name,
  state: 'stopped',
  version: 2,
  environmentId: null
})

async function load(listDistros: () => Promise<WslHostDistro[]>) {
  vi.resetModules()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { runtimeEnvironments: { wslHosts: { listDistros } } }
  })
  return import('./wsl-bridge-distro-registry')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('wsl-bridge-distro-registry', () => {
  it('drops an unregistered distro on a focus re-read, throttled to once per 15 s', async () => {
    const listDistros = vi
      .fn<() => Promise<WslHostDistro[]>>()
      .mockResolvedValueOnce([distro('Ubuntu'), distro('Gone')])
      .mockResolvedValue([distro('Ubuntu')])
    const registry = await load(listDistros)
    await registry.refreshWslBridgeDistroRegistry()
    expect(registry.useWslBridgeDistroRegistry.getState().registry?.registered).toEqual(
      new Set(['ubuntu', 'gone'])
    )

    registry.refreshWslBridgeDistroRegistryOnFocus(1_000_000 + 14_999)
    expect(listDistros).toHaveBeenCalledTimes(1)

    registry.refreshWslBridgeDistroRegistryOnFocus(1_000_000 + 15_000)
    await vi.waitFor(() =>
      expect(registry.useWslBridgeDistroRegistry.getState().registry?.registered).toEqual(
        new Set(['ubuntu'])
      )
    )
    expect(listDistros).toHaveBeenCalledTimes(2)
  })

  it('joins a read already under way instead of starting another', async () => {
    let settle: (distros: WslHostDistro[]) => void = () => {}
    const listDistros = vi.fn(() => new Promise<WslHostDistro[]>((resolve) => (settle = resolve)))
    const registry = await load(listDistros)
    const first = registry.refreshWslBridgeDistroRegistry()
    const second = registry.refreshWslBridgeDistroRegistry()
    expect(second).toBe(first)
    settle([distro('Ubuntu')])
    await first
    expect(listDistros).toHaveBeenCalledTimes(1)
  })
})
