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
