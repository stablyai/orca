import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WorktreeVisibilityDefaults } from '#shared/repository/repo-types'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))

type Gate = { promise: Promise<void>; open: () => void; fail: (error: Error) => void }
function gate(): Gate {
  let open!: () => void
  let fail!: (error: Error) => void
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve
    fail = reject
  })
  return { promise, open, fail }
}

function defaultsFor(rootPath: string): WorktreeVisibilityDefaults {
  return {
    external: 'hide',
    customSources: [{ id: rootPath.replaceAll('/', '-'), rootPath }]
  }
}

describe('owner worktree visibility hydration', () => {
  it('does not roll back saves acknowledged while it was reading the default host', async () => {
    let releaseDefaultHostRead!: () => void
    callRuntimeRpcMock.mockImplementation(
      async (_target: unknown, method: string, params?: Partial<GlobalSettings>) => {
        if (method === 'settings.update') {
          return { settings: params }
        }
        await new Promise<void>((resolve) => (releaseDefaultHostRead = resolve))
        return { settings: { worktreeVisibilityDefaults: defaultsFor('/srv/a-before') } }
      }
    )
    const settings = { ...getDefaultSettings('/Users/test'), activeRuntimeEnvironmentId: 'env-a' }
    vi.stubGlobal('window', { api: { settings: { get: async () => settings } } })
    useAppStore.setState({
      settings,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => []),
      worktreeVisibilityDefaultsByHost: {
        'runtime:env-a': defaultsFor('/srv/a-before'),
        'runtime:env-b': defaultsFor('/srv/b-before')
      }
    })

    const hydration = useAppStore.getState().fetchSettings()
    await vi.waitFor(() => expect(releaseDefaultHostRead).toBeDefined())
    const { saveWorktreeVisibilityDefaults } = useAppStore.getState()
    await saveWorktreeVisibilityDefaults(
      { kind: 'environment', environmentId: 'env-a' },
      defaultsFor('/srv/a-saved')
    )
    await saveWorktreeVisibilityDefaults(
      { kind: 'environment', environmentId: 'env-b' },
      defaultsFor('/srv/b-saved')
    )
    releaseDefaultHostRead()
    await hydration

    expect(useAppStore.getState().worktreeVisibilityDefaultsByHost).toMatchObject({
      'runtime:env-a': defaultsFor('/srv/a-saved'),
      'runtime:env-b': defaultsFor('/srv/b-saved')
    })
  })
})

// Losing either value here silently sends new projects to the wrong server or reverts a saved setting.
describe('default server switch racing other settings work', () => {
  let saved: GlobalSettings
  let probes: Record<string, Gate>
  let ownerReads: Record<string, Gate>
  let beforeSwitchWrite: () => Promise<void>
  let beforeSave: () => Promise<void>

  const store = () => useAppStore.getState()
  const switchTo = (id: string | null) => store().setActiveRuntimeEnvironmentPreference(id)
  const reached = (gates: Record<string, Gate>, id: string) =>
    vi.waitFor(() => expect(gates[id]).toBeDefined())

  beforeEach(() => {
    saved = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: null,
      keepScreenOn: false,
      worktreeVisibilityDefaults: defaultsFor('/local')
    }
    probes = {}
    ownerReads = {}
    beforeSwitchWrite = async () => {}
    beforeSave = async () => {}
    callRuntimeRpcMock.mockImplementation(async ({ environmentId }: { environmentId: string }) => {
      ownerReads[environmentId] = gate()
      await ownerReads[environmentId].promise
      return { settings: { worktreeVisibilityDefaults: defaultsFor(`/srv/${environmentId}`) } }
    })
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          getStatus: async ({ selector }: { selector: string }) => {
            probes[selector] = gate()
            await probes[selector].promise
            return {
              ok: true,
              result: {
                runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
              }
            }
          }
        },
        settings: {
          get: async () => ({ ...saved }),
          set: async (updates: Partial<GlobalSettings>) => {
            await beforeSave()
            saved = { ...saved, ...updates }
            return { ...saved }
          },
          setActiveRuntimeEnvironmentPreference: async (args: { environmentId: string | null }) => {
            // Main looks a server up before saving it; This computer is saved at once.
            if (args.environmentId) {
              await beforeSwitchWrite()
            }
            saved = { ...saved, activeRuntimeEnvironmentId: args.environmentId }
            return { ...saved }
          }
        }
      }
    })
    useAppStore.setState({
      settings: saved,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchRepos: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => []),
      fetchWorktreeLineage: vi.fn(async () => {}),
      fetchBrowserSessionProfiles: vi.fn(async () => {}),
      worktreeVisibilityDefaultsByHost: { local: defaultsFor('/local') },
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null,
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null
    })
  })

  it.each([
    ['a save', () => store().updateSettings({ keepScreenOn: true }), true],
    ['a settings read', () => store().fetchSettings(), false]
  ])('keeps the switch when %s lands during the reachability check', async (_, work, keepOn) => {
    const switched = switchTo('env-a')
    await reached(probes, 'env-a')
    await work()
    probes['env-a']!.open()
    await reached(ownerReads, 'env-a')
    ownerReads['env-a']!.open()

    expect(await switched).toBe(true)
    const expected = { activeRuntimeEnvironmentId: 'env-a', keepScreenOn: keepOn }
    expect(saved).toMatchObject(expected)
    expect(store().settings).toMatchObject({
      ...expected,
      worktreeVisibilityDefaults: defaultsFor('/srv/env-a')
    })
  })

  it('keeps both values when a save lands after the switch is written', async () => {
    const switched = switchTo('env-a')
    await reached(probes, 'env-a')
    probes['env-a']!.open()
    await reached(ownerReads, 'env-a')
    await store().updateSettings({ keepScreenOn: true })
    ownerReads['env-a']!.open()

    expect(await switched).toBe(true)
    expect(store().settings).toMatchObject({
      activeRuntimeEnvironmentId: 'env-a',
      keepScreenOn: true,
      worktreeVisibilityDefaults: defaultsFor('/srv/env-a')
    })
    expect(store().fetchRepos).toHaveBeenCalledWith({ runtimeEnvironmentId: 'env-a' })
  })

  it('keeps both values when a save started before the switch finishes after it', async () => {
    const slowSave = gate()
    beforeSave = () => slowSave.promise
    const save = store().updateSettings({ keepScreenOn: true })
    const switched = switchTo('env-a')
    await reached(probes, 'env-a')
    probes['env-a']!.open()
    await reached(ownerReads, 'env-a')
    ownerReads['env-a']!.open()
    expect(await switched).toBe(true)
    slowSave.open()
    await save

    expect(store().settings).toMatchObject({
      activeRuntimeEnvironmentId: 'env-a',
      keepScreenOn: true,
      worktreeVisibilityDefaults: defaultsFor('/srv/env-a')
    })
  })

  it('ends on the last server picked, whichever check finishes last', async () => {
    const toA = switchTo('env-a')
    await reached(probes, 'env-a')
    const toB = switchTo('env-b')
    await reached(probes, 'env-b')
    probes['env-b']!.open()
    await reached(ownerReads, 'env-b')
    ownerReads['env-b']!.open()
    expect(await toB).toBe(true)
    probes['env-a']!.open()

    expect(await toA).toBe(false)
    expect(saved.activeRuntimeEnvironmentId).toBe('env-b')
    expect(store().settings?.activeRuntimeEnvironmentId).toBe('env-b')
  })

  it('returns to This computer when it is picked while the switch away is being checked', async () => {
    const toA = switchTo('env-a')
    await reached(probes, 'env-a')
    expect(await switchTo(null)).toBe(true)
    probes['env-a']!.open()

    expect(await toA).toBe(false)
    expect(saved.activeRuntimeEnvironmentId).toBeNull()
    expect(store().settings?.activeRuntimeEnvironmentId).toBeNull()
  })

  it('returns to This computer when it is picked while the switch away is being written', async () => {
    const lookup = gate()
    const writing = gate()
    beforeSwitchWrite = async () => {
      writing.open()
      await lookup.promise
    }
    const toA = switchTo('env-a')
    await reached(probes, 'env-a')
    probes['env-a']!.open()
    await writing.promise
    const toLocal = switchTo(null)
    lookup.open()
    await reached(ownerReads, 'env-a')
    expect(await toLocal).toBe(true)
    ownerReads['env-a']!.open()
    expect(await toA).toBe(false)

    expect(saved.activeRuntimeEnvironmentId).toBeNull()
    expect(store().settings).toMatchObject({
      activeRuntimeEnvironmentId: null,
      worktreeVisibilityDefaults: defaultsFor('/local')
    })
  })

  it.each(['unreachable', 'write rejected'])(
    'keeps the previous server and a concurrent save when the switch fails: %s',
    async (failure) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      beforeSwitchWrite = async () => {
        throw new Error('disk full')
      }
      const switched = switchTo('env-a')
      await reached(probes, 'env-a')
      await store().updateSettings({ keepScreenOn: true })
      if (failure === 'unreachable') {
        probes['env-a']!.fail(new Error('timeout'))
      } else {
        probes['env-a']!.open()
      }

      expect(await switched).toBe(false)
      const expected = { activeRuntimeEnvironmentId: null, keepScreenOn: true }
      expect(saved).toMatchObject(expected)
      expect(store().settings).toMatchObject(expected)
    }
  )

  it('lands once when the same server is picked twice', async () => {
    const first = switchTo('env-a')
    await reached(probes, 'env-a')
    const firstProbe = probes['env-a']!
    const second = switchTo('env-a')
    await vi.waitFor(() => expect(probes['env-a']).not.toBe(firstProbe))
    firstProbe.open()
    await first
    expect(saved.activeRuntimeEnvironmentId).toBeNull()
    probes['env-a']!.open()
    await reached(ownerReads, 'env-a')
    ownerReads['env-a']!.open()

    expect(await second).toBe(true)
    expect(saved.activeRuntimeEnvironmentId).toBe('env-a')
    expect(store().settings?.activeRuntimeEnvironmentId).toBe('env-a')
    expect(await switchTo('env-a')).toBe(true)
  })
})

// A later failed save must not hide an earlier persisted save or undo concurrent updates.
describe('overlapping settings saves', () => {
  const store = () => useAppStore.getState()

  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    useAppStore.setState({
      worktreeVisibilityDefaultsByHost: {},
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null,
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null
    })
  })

  it.each(['before', 'after'] as const)(
    'keeps an earlier successful save when a later save fails %s it resolves',
    async (failureOrder) => {
      let saved: GlobalSettings = {
        ...getDefaultSettings('/Users/test'),
        localAccountRuntime: 'wsl'
      }
      const writes: Gate[] = []
      vi.stubGlobal('window', {
        api: {
          settings: {
            set: async (updates: Partial<GlobalSettings>) => {
              const writeGate = gate()
              writes.push(writeGate)
              await writeGate.promise
              saved = { ...saved, ...updates }
              return { ...saved }
            }
          }
        }
      })
      useAppStore.setState({ settings: saved })

      const first = store().updateSettingsOrThrow({ localAccountRuntime: 'host' })
      await vi.waitFor(() => expect(writes).toHaveLength(1))
      const second = store().updateSettingsOrThrow({ localAccountRuntime: 'wsl' })
      await vi.waitFor(() => expect(writes).toHaveLength(2))

      if (failureOrder === 'before') {
        writes[1]!.fail(new Error('save failed'))
        await expect(second).rejects.toThrow('save failed')
        writes[0]!.open()
        await first
      } else {
        writes[0]!.open()
        await first
        writes[1]!.fail(new Error('save failed'))
        await expect(second).rejects.toThrow('save failed')
      }

      expect(saved.localAccountRuntime).toBe('host')
      expect(store().settings?.localAccountRuntime).toBe('host')
    }
  )

  it('keeps a newer successful save when an older save resolves after it', async () => {
    let saved: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      localAccountRuntime: 'wsl'
    }
    const firstReply = gate()
    let callCount = 0
    vi.stubGlobal('window', {
      api: {
        settings: {
          set: async (updates: Partial<GlobalSettings>) => {
            callCount += 1
            saved = { ...saved, ...updates }
            const snapshot = { ...saved }
            if (callCount === 1) {
              await firstReply.promise
            }
            return snapshot
          }
        }
      }
    })
    useAppStore.setState({ settings: saved })

    const first = store().updateSettingsOrThrow({ localAccountRuntime: 'host' })
    await store().updateSettingsOrThrow({ localAccountRuntime: 'wsl' })
    expect(store().settings?.localAccountRuntime).toBe('wsl')

    firstReply.open()
    await first

    expect(saved.localAccountRuntime).toBe('wsl')
    expect(store().settings?.localAccountRuntime).toBe('wsl')
  })

  it('keeps an earlier local save when a concurrent remote visibility save fails', async () => {
    const initialDefaults = defaultsFor('/srv/a-before')
    let saved: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a',
      keepScreenOn: false,
      worktreeVisibilityDefaults: initialDefaults
    }
    const localWrite = gate()
    const remoteWrite = gate()
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'settings.update') {
        await remoteWrite.promise
      }
      return { settings: { worktreeVisibilityDefaults: initialDefaults } }
    })
    vi.stubGlobal('window', {
      api: {
        settings: {
          set: async (updates: Partial<GlobalSettings>) => {
            await localWrite.promise
            saved = { ...saved, ...updates }
            return { ...saved }
          }
        }
      }
    })
    useAppStore.setState({
      settings: saved,
      worktreeVisibilityDefaultsByHost: { 'runtime:env-a': initialDefaults },
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      fetchAllWorktrees: vi.fn(async () => [])
    })

    const localSave = store().updateSettingsOrThrow({ keepScreenOn: true })
    const remoteSave = store().updateSettingsOrThrow({
      worktreeVisibilityDefaults: defaultsFor('/srv/a-failed')
    })

    localWrite.open()
    await localSave
    remoteWrite.fail(new Error('rpc failed'))
    await expect(remoteSave).rejects.toThrow('rpc failed')

    expect(store().settings).toMatchObject({
      activeRuntimeEnvironmentId: 'env-a',
      keepScreenOn: true,
      worktreeVisibilityDefaults: initialDefaults
    })
  })

  it('keeps owner visibility hydration when a concurrent visibility save fails', async () => {
    let ownerRead: Gate | undefined
    const hydratedDefaults = defaultsFor('/srv/a-hydrated')
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'settings.update') {
        throw new Error('rpc failed')
      }
      ownerRead = gate()
      await ownerRead.promise
      return { settings: { worktreeVisibilityDefaults: hydratedDefaults } }
    })
    const initial: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a'
    }
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => ({ ...initial })
        }
      }
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
    })

    const hydration = store().fetchSettings()
    await vi.waitFor(() => expect(ownerRead).toBeDefined())
    await expect(
      store().updateSettingsOrThrow({
        worktreeVisibilityDefaults: defaultsFor('/srv/a-failed')
      })
    ).rejects.toThrow('rpc failed')
    ownerRead!.open()
    await hydration

    expect(store().settings?.worktreeVisibilityDefaults).toEqual(hydratedDefaults)
  })

  it('invalidates owner hydration started after a visibility save began', async () => {
    const settingsRead = gate()
    let ownerRead: Gate | undefined
    const saveWrite = gate()
    const staleDefaults = defaultsFor('/srv/a-stale')
    const savedDefaults = defaultsFor('/srv/a-saved')
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'settings.update') {
        await saveWrite.promise
        return { settings: { worktreeVisibilityDefaults: savedDefaults } }
      }
      ownerRead = gate()
      await ownerRead.promise
      return { settings: { worktreeVisibilityDefaults: staleDefaults } }
    })
    const initial: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a'
    }
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => {
            await settingsRead.promise
            return { ...initial }
          }
        }
      }
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      fetchAllWorktrees: vi.fn(async () => [])
    })

    const hydration = store().fetchSettings()
    const save = store().updateSettingsOrThrow({ worktreeVisibilityDefaults: savedDefaults })
    settingsRead.open()
    await vi.waitFor(() => expect(ownerRead).toBeDefined())
    saveWrite.open()
    await save
    ownerRead!.open()
    await hydration

    expect(store().settings?.worktreeVisibilityDefaults).toEqual(savedDefaults)
  })

  it('keeps new server hydration when an older server visibility save finishes', async () => {
    const saveA = gate()
    const probeB = gate()
    let readB: Gate | undefined
    const defaultsA = defaultsFor('/srv/a-saved')
    const defaultsB = defaultsFor('/srv/b-hydrated')
    let saved: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a',
      worktreeVisibilityDefaults: defaultsFor('/srv/a-before')
    }
    callRuntimeRpcMock.mockImplementation(
      async ({ environmentId }: { environmentId: string }, method: string) => {
        if (method === 'settings.update') {
          if (environmentId === 'env-a') {
            await saveA.promise
          }
          return { settings: { worktreeVisibilityDefaults: defaultsA } }
        }
        readB = gate()
        await readB.promise
        return { settings: { worktreeVisibilityDefaults: defaultsB } }
      }
    )
    const setDefaultHost = async ({ environmentId }: { environmentId: string | null }) => {
      saved = { ...saved, activeRuntimeEnvironmentId: environmentId }
      return { ...saved }
    }
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          getStatus: async () => {
            await probeB.promise
            return {
              ok: true,
              result: {
                runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
              }
            }
          }
        },
        settings: { setActiveRuntimeEnvironmentPreference: setDefaultHost }
      }
    })
    useAppStore.setState({
      settings: saved,
      fetchRepos: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => []),
      fetchWorktreeLineage: vi.fn(async () => {}),
      fetchBrowserSessionProfiles: vi.fn(async () => {}),
      worktreeVisibilityDefaultsByHost: { 'runtime:env-a': defaultsFor('/srv/a-before') },
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
    })

    const saveOnA = store().updateSettingsOrThrow({ worktreeVisibilityDefaults: defaultsA })
    const switchToB = store().setActiveRuntimeEnvironmentPreference('env-b')
    probeB.open()
    await vi.waitFor(() => expect(readB).toBeDefined())
    saveA.open()
    await saveOnA
    readB!.open()
    expect(await switchToB).toBe(true)

    expect(store().settings).toMatchObject({
      activeRuntimeEnvironmentId: 'env-b',
      worktreeVisibilityDefaults: defaultsB
    })
    expect(store().worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId).toBe('env-b')
    expect(store().worktreeVisibilityDefaultsByHost['runtime:env-a']).toEqual(defaultsA)
  })
})
