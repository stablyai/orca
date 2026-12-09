// @vitest-environment happy-dom
// The cards re-ask main on every focus while bridge projects exist, card shown or not, so a distro
// unregistered or (re)registered outside Orca updates them without a restart; main's shared
// minute keeps that cheap. Check again asks main to read now.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslBridgeDistroRegistration } from '../../../../shared/wsl-move/wsl-bridge-distro-registration'
import * as registryModule from './wsl-bridge-distro-registry'

type Read = (request?: { fresh?: boolean }) => Promise<WslBridgeDistroRegistration[] | null>

function load(distroRegistrations: Read) {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { wslMove: { distroRegistrations } }
  })
  registryModule.useWslBridgeDistroRegistry.setState({ registry: null })
  return registryModule
}

const ubuntu: WslBridgeDistroRegistration = { name: 'Ubuntu', version: 2 }
const gone: WslBridgeDistroRegistration = { name: 'Gone', version: 2 }

afterEach(cleanup)

describe('wsl-bridge-distro-registry', () => {
  it('re-asks on every focus while bridge projects exist, so a re-registered distro comes back', async () => {
    const read = vi.fn<Read>().mockResolvedValueOnce([ubuntu]).mockResolvedValue([ubuntu, gone])
    const registry = load(read)
    renderHook(() => registry.useWslBridgeDistroRegistryRefresh(true))
    await vi.waitFor(() =>
      expect(registry.useWslBridgeDistroRegistry.getState().registry?.registered).toEqual(
        new Set(['ubuntu'])
      )
    )
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await vi.waitFor(() =>
      expect(registry.useWslBridgeDistroRegistry.getState().registry?.registered).toEqual(
        new Set(['ubuntu', 'gone'])
      )
    )
    expect(read).toHaveBeenNthCalledWith(2, { fresh: false })
  })

  it('asks nothing without bridge projects', async () => {
    const read = vi.fn<Read>().mockResolvedValue([ubuntu])
    const registry = load(read)
    renderHook(() => registry.useWslBridgeDistroRegistryRefresh(false))
    window.dispatchEvent(new Event('focus'))
    expect(read).not.toHaveBeenCalled()
  })

  it('joins a focus read under way, but Check again always asks main to read now', async () => {
    let settle: (distros: WslBridgeDistroRegistration[]) => void = () => {}
    const read = vi.fn<Read>(() => new Promise((resolve) => (settle = resolve)))
    const registry = load(read)
    const first = registry.refreshWslBridgeDistroRegistry()
    expect(registry.refreshWslBridgeDistroRegistry()).toBe(first)
    expect(read).toHaveBeenCalledTimes(1)
    void registry.refreshWslBridgeDistroRegistry({ fresh: true })
    expect(read).toHaveBeenLastCalledWith({ fresh: true })
    expect(read).toHaveBeenCalledTimes(2)
    settle([ubuntu])
  })

  it("keeps Check again's answer when an older, slower focus read resolves after it", async () => {
    const settles: ((distros: WslBridgeDistroRegistration[]) => void)[] = []
    const read = vi.fn<Read>(() => new Promise((resolve) => settles.push(resolve)))
    const registry = load(read)
    const focusRead = registry.refreshWslBridgeDistroRegistry()
    const checkAgain = registry.refreshWslBridgeDistroRegistry({ fresh: true })
    settles[1]([ubuntu])
    await checkAgain
    settles[0]([ubuntu, gone])
    await focusRead
    expect(registry.useWslBridgeDistroRegistry.getState().registry?.registered).toEqual(
      new Set(['ubuntu'])
    )
  })
})
