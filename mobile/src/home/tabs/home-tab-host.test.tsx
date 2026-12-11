// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostCatalogEntry, HostProfile } from '../../host-catalog/host-profile'
import { createInMemoryAsyncStorage } from '../../test-support/in-memory-async-storage'
import type * as HomeTabHostExports from './home-tab-host'
import type { HomeTabHostId, UseHomeTabHostOptions } from './home-tab-host'

let storage = createInMemoryAsyncStorage()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (key: string) => storage.getItem(key),
    setItem: (key: string, value: string) => storage.setItem(key, value),
    removeItem: (key: string) => storage.removeItem(key)
  }
}))

function host(id: string, lastConnected = 0): HostProfile {
  return {
    id,
    name: id,
    endpoint: `ws://${id}`,
    deviceToken: 'token',
    publicKeyB64: `key-${id}`,
    lastConnected
  }
}

function readyEntry(profile: HostProfile): HostCatalogEntry {
  const { deviceToken: _token, ...rest } = profile
  return { ...rest, credentialStatus: 'ready', profile }
}

function unavailableEntry(profile: HostProfile): HostCatalogEntry {
  const { deviceToken: _token, ...rest } = profile
  return { ...rest, credentialStatus: 'temporarily-unavailable', profile: null }
}

const win = host('win', 200)
const mac = host('mac', 100)
const lin = host('lin', 50)

type HomeTabHostModule = typeof HomeTabHostExports

async function loadFreshModule(): Promise<HomeTabHostModule> {
  vi.resetModules()
  return import('./home-tab-host')
}

type ProbeResult = {
  hostId: string | null
  loading: boolean
  pick: (hostId: string) => void
}

function mountProbe(mod: HomeTabHostModule, tab: HomeTabHostId, initial: UseHomeTabHostOptions) {
  const root: Root = createRoot(document.createElement('div'))
  const latest: ProbeResult = { hostId: null, loading: true, pick: () => {} }

  function Probe(props: UseHomeTabHostOptions) {
    const result = mod.useHomeTabHost(tab, props)
    latest.hostId = result.host?.id ?? null
    latest.loading = result.loading
    latest.pick = result.pick
    return null
  }

  const render = (options: UseHomeTabHostOptions) => {
    act(() => {
      root.render(createElement(Probe, options))
    })
  }

  render(initial)
  return {
    latest,
    render,
    unmount: () => {
      act(() => {
        root.unmount()
      })
    }
  }
}

async function settleStorage(mod: HomeTabHostModule): Promise<void> {
  await act(async () => {
    await mod.hydrateHomeTabHosts()
  })
}

beforeEach(() => {
  storage = createInMemoryAsyncStorage()
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useHomeTabHost', () => {
  it('stays on the shown desktop across restarts and host reordering', async () => {
    const mod = await loadFreshModule()
    const catalog = [readyEntry(win), readyEntry(mac)]
    const probe = mountProbe(mod, 'usage', {
      hosts: [win, mac],
      preferred: [win, mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await settleStorage(mod)
    expect(probe.latest.loading).toBe(false)
    expect(probe.latest.hostId).toBe('win')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')

    // Windows restarts while Mac stays connected.
    probe.render({
      hosts: [win, mac],
      preferred: [mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(probe.latest.hostId).toBe('win')

    // Mac becomes more recent and Windows reconnects behind it.
    probe.render({
      hosts: [mac, win],
      preferred: [mac, win],
      catalog: [readyEntry(mac), readyEntry(win)],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(probe.latest.hostId).toBe('win')
    probe.unmount()
  })

  it('persists latched and picked desktops independently per tab across cold relaunches', async () => {
    const first = await loadFreshModule()
    const catalog = [readyEntry(win), readyEntry(mac)]
    const usage = mountProbe(first, 'usage', {
      hosts: [win, mac],
      preferred: [win, mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    const automations = mountProbe(first, 'automations', {
      hosts: [win, mac],
      preferred: [win, mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await settleStorage(first)
    await act(async () => {
      automations.latest.pick('mac')
    })
    expect(usage.latest.hostId).toBe('win')
    expect(automations.latest.hostId).toBe('mac')
    usage.unmount()
    automations.unmount()

    const relaunched = await loadFreshModule()
    const usageAfter = mountProbe(relaunched, 'usage', {
      hosts: [win, mac],
      preferred: [mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    const automationsAfter = mountProbe(relaunched, 'automations', {
      hosts: [win, mac],
      preferred: [win],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await settleStorage(relaunched)
    expect(usageAfter.latest.hostId).toBe('win')
    expect(automationsAfter.latest.hostId).toBe('mac')
    usageAfter.unmount()
    automationsAfter.unmount()
  })

  it('holds loading without flashing a fallback desktop and recovers if storage hangs or fails', async () => {
    await storage.setItem('orca:homeTabHost:usage', 'win')
    const realGet = storage.getItem.bind(storage)
    let releaseUsage!: (value: string | null) => void
    const getSpy = vi.spyOn(storage, 'getItem').mockImplementation((key) => {
      if (key === 'orca:homeTabHost:usage') {
        return new Promise<string | null>((resolve) => {
          releaseUsage = resolve
        })
      }
      return realGet(key)
    })

    const pendingMod = await loadFreshModule()
    const pendingProbe = mountProbe(pendingMod, 'usage', {
      hosts: [],
      preferred: [],
      catalog: [],
      catalogLoaded: false,
      catalogAuthoritative: false
    })
    expect(pendingProbe.latest.loading).toBe(true)
    expect(pendingProbe.latest.hostId).toBeNull()

    pendingProbe.render({
      hosts: [win, mac],
      preferred: [mac],
      catalog: [readyEntry(win), readyEntry(mac)],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(pendingProbe.latest.loading).toBe(true)
    expect(pendingProbe.latest.hostId).toBeNull()

    releaseUsage('win')
    await settleStorage(pendingMod)
    expect(pendingProbe.latest.loading).toBe(false)
    expect(pendingProbe.latest.hostId).toBe('win')
    pendingProbe.unmount()
    getSpy.mockRestore()

    // Failed storage read: never overwrites disk, stays sticky in memory, still persists explicit picks.
    const failSpy = vi.spyOn(storage, 'getItem').mockImplementation((key) => {
      if (key === 'orca:homeTabHost:usage') {
        return Promise.reject(new Error('storage busy'))
      }
      return realGet(key)
    })
    const failedMod = await loadFreshModule()
    const catalog = [readyEntry(win), readyEntry(mac)]
    const failedProbe = mountProbe(failedMod, 'usage', {
      hosts: [win, mac],
      preferred: [mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await settleStorage(failedMod)
    failSpy.mockRestore()

    expect(failedProbe.latest.loading).toBe(false)
    expect(failedProbe.latest.hostId).toBe('mac')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')

    failedProbe.render({
      hosts: [win, mac],
      preferred: [win, mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(failedProbe.latest.hostId).toBe('mac')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')

    await act(async () => {
      failedProbe.latest.pick('mac')
    })
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('mac')

    // A rejected write for a new pick can be retried by picking the same desktop again.
    vi.spyOn(storage, 'setItem').mockRejectedValueOnce(new Error('disk full'))
    await act(async () => {
      failedProbe.latest.pick('win')
    })
    expect(failedProbe.latest.hostId).toBe('win')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('mac')
    await act(async () => {
      failedProbe.latest.pick('win')
    })
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')
    failedProbe.unmount()

    // Hung storage read: times out into fallback instead of loading forever, without overwriting disk.
    await storage.setItem('orca:homeTabHost:usage', 'win')
    vi.useFakeTimers()
    const hungSpy = vi.spyOn(storage, 'getItem').mockImplementation((key) => {
      if (key === 'orca:homeTabHost:usage') {
        return new Promise<string | null>(() => {})
      }
      return realGet(key)
    })
    const hungMod = await loadFreshModule()
    const hungProbe = mountProbe(hungMod, 'usage', {
      hosts: [win, mac],
      preferred: [mac],
      catalog,
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(hungProbe.latest.loading).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    hungSpy.mockRestore()
    expect(hungProbe.latest.loading).toBe(false)
    expect(hungProbe.latest.hostId).toBe('mac')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')
    hungProbe.unmount()
  })

  it('preserves saved desktop across credential gaps and unauthoritative catalogs, keeps fallback sticky, and updates on unpair', async () => {
    await storage.setItem('orca:homeTabHost:usage', 'win')
    const mod = await loadFreshModule()
    const probe = mountProbe(mod, 'usage', {
      hosts: [mac, lin],
      preferred: [mac, lin],
      catalog: [unavailableEntry(win), readyEntry(mac), readyEntry(lin)],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await settleStorage(mod)

    // Saved desktop unavailable: shows Mac and preserves 'win' on disk.
    expect(probe.latest.hostId).toBe('mac')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')

    // Fallback Mac stays sticky in memory while Mac restarts and Linux stays connected.
    probe.render({
      hosts: [mac, lin],
      preferred: [lin],
      catalog: [unavailableEntry(win), readyEntry(mac), readyEntry(lin)],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(probe.latest.hostId).toBe('mac')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')

    // Failed catalog read preserves saved 'win'.
    probe.render({
      hosts: [],
      preferred: [],
      catalog: [],
      catalogLoaded: true,
      catalogAuthoritative: false
    })
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('win')

    // Saved desktop returns: restores 'win'.
    probe.render({
      hosts: [win, mac, lin],
      preferred: [lin],
      catalog: [readyEntry(win), readyEntry(mac), readyEntry(lin)],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    expect(probe.latest.hostId).toBe('win')

    // Genuine unpair: authoritatively absent from catalog -> switches to Mac and persists it.
    probe.render({
      hosts: [mac],
      preferred: [mac],
      catalog: [readyEntry(mac)],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(probe.latest.hostId).toBe('mac')
    expect(await storage.getItem('orca:homeTabHost:usage')).toBe('mac')

    // Removing the last desktop clears storage.
    probe.render({
      hosts: [],
      preferred: [],
      catalog: [],
      catalogLoaded: true,
      catalogAuthoritative: true
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(probe.latest.hostId).toBeNull()
    expect(await storage.getItem('orca:homeTabHost:usage')).toBeNull()
    probe.unmount()
  })
})
