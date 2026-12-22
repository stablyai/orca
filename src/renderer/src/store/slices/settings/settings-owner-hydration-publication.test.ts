import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { invalidateHttpsOnlyWrites } from './worktree-visibility-settings-write'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))

function defaultsFor(rootPath: string): WorktreeVisibilityDefaults {
  return { external: 'hide', customSources: [{ id: rootPath, rootPath }] }
}

describe('owner worktree visibility hydration', () => {
  for (const targetChanged of [false, true]) {
    it(`retains the committed policy when ${targetChanged ? 'the target changes' : 'defaults are absent'} during a failed remote update`, async () => {
      const initial: GlobalSettings = {
        ...getDefaultSettings('/Users/test'),
        activeRuntimeEnvironmentId: 'env-a',
        runtimePairingHttpsOnly: false
      }
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      let entered = false
      vi.stubGlobal('window', {
        api: {
          settings: {
            set: async (updates: Partial<GlobalSettings>) => ({ ...initial, ...updates })
          }
        }
      })
      callRuntimeRpcMock.mockImplementation(async () => {
        entered = true
        await gate
        throw new Error('remote defaults failed')
      })
      useAppStore.setState({
        settings: { ...initial, worktreeVisibilityDefaults: undefined },
        worktreeVisibilityDefaultsByHost: {},
        worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
        worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
      })
      const pending = useAppStore.getState().updateSettingsOrThrow({
        runtimePairingHttpsOnly: true,
        worktreeVisibilityDefaults: { external: 'hide' }
      })
      const result = expect(pending).rejects.toThrow('remote defaults failed')
      await vi.waitFor(() => expect(entered).toBe(true))
      if (targetChanged) {
        useAppStore.setState((state) => ({
          settings: { ...state.settings!, activeRuntimeEnvironmentId: 'env-b' }
        }))
      }
      release()
      await result
      expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
    })
  }
  it('retains the committed policy on success when the target changes during the remote update', async () => {
    const initial: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a',
      runtimePairingHttpsOnly: false
    }
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered = false
    vi.stubGlobal('window', {
      api: {
        settings: {
          set: async (updates: Partial<GlobalSettings>) => ({ ...initial, ...updates })
        }
      }
    })
    callRuntimeRpcMock.mockImplementation(async () => {
      entered = true
      await gate
      return { settings: { worktreeVisibilityDefaults: { external: 'hide' } } }
    })
    useAppStore.setState({
      settings: { ...initial, worktreeVisibilityDefaults: undefined },
      worktreeVisibilityDefaultsByHost: {},
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
    })
    const pending = useAppStore.getState().updateSettingsOrThrow({
      runtimePairingHttpsOnly: true,
      worktreeVisibilityDefaults: { external: 'hide' }
    })
    await vi.waitFor(() => expect(entered).toBe(true))
    useAppStore.setState((state) => ({
      settings: { ...state.settings!, activeRuntimeEnvironmentId: 'env-b' }
    }))
    release()
    await pending
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
    expect(useAppStore.getState().settings?.activeRuntimeEnvironmentId).toBe('env-b')
  })
  for (const remoteFails of [false, true]) {
    it(`preserves another window's newer policy when remote defaults ${remoteFails ? 'fail' : 'succeed'}`, async () => {
      const initial: GlobalSettings = {
        ...getDefaultSettings('/Users/test'),
        activeRuntimeEnvironmentId: 'env-a',
        runtimePairingHttpsOnly: false
      }
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      let entered = false
      vi.stubGlobal('window', {
        api: {
          settings: {
            set: async (updates: Partial<GlobalSettings>) => ({ ...initial, ...updates })
          }
        }
      })
      callRuntimeRpcMock.mockImplementation(async () => {
        entered = true
        await gate
        if (remoteFails) {
          throw new Error('remote defaults failed')
        }
        return { settings: { worktreeVisibilityDefaults: { external: 'hide' } } }
      })
      useAppStore.setState({
        settings: initial,
        worktreeVisibilityDefaultsByHost: { 'runtime:env-a': { external: 'hide' } },
        worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
        worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
      })
      const pending = useAppStore.getState().updateSettingsOrThrow({
        runtimePairingHttpsOnly: true,
        worktreeVisibilityDefaults: { external: 'hide' }
      })
      const result = remoteFails
        ? expect(pending).rejects.toThrow('remote defaults failed')
        : expect(pending).resolves.toBeUndefined()
      await vi.waitFor(() => expect(entered).toBe(true))
      invalidateHttpsOnlyWrites()
      useAppStore.setState((state) => ({
        settings: { ...state.settings!, runtimePairingHttpsOnly: false }
      }))
      release()
      await result
      expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(false)
    })
  }
  for (const remoteFails of [false, true]) {
    it(`preserves another window's newer policy for a non-policy remote save when remote defaults ${remoteFails ? 'fail' : 'succeed'}`, async () => {
      const initial: GlobalSettings = {
        ...getDefaultSettings('/Users/test'),
        activeRuntimeEnvironmentId: 'env-a',
        runtimePairingHttpsOnly: false
      }
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      let entered = false
      vi.stubGlobal('window', {
        api: {
          settings: {
            get: async () => ({ ...initial, runtimePairingHttpsOnly: true }),
            set: async (updates: Partial<GlobalSettings>) => ({ ...initial, ...updates })
          }
        }
      })
      callRuntimeRpcMock.mockImplementation(async () => {
        entered = true
        await gate
        if (remoteFails) {
          throw new Error('remote defaults failed')
        }
        return { settings: { worktreeVisibilityDefaults: { external: 'hide' } } }
      })
      useAppStore.setState({
        settings: initial,
        worktreeVisibilityDefaultsByHost: { 'runtime:env-a': { external: 'hide' } },
        worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
        worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
      })
      const pending = useAppStore.getState().updateSettingsOrThrow({
        worktreeVisibilityDefaults: { external: 'hide' }
      })
      const result = remoteFails
        ? expect(pending).rejects.toThrow('remote defaults failed')
        : expect(pending).resolves.toBeUndefined()
      await vi.waitFor(() => expect(entered).toBe(true))
      invalidateHttpsOnlyWrites()
      useAppStore.setState((state) => ({
        settings: { ...state.settings!, runtimePairingHttpsOnly: true }
      }))
      release()
      await result
      expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
    })
  }
  it("preserves another window's newer policy during a runtime environment switch", async () => {
    const initial: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a',
      runtimePairingHttpsOnly: false
    }
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered = false
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          getStatus: async () => ({
            ok: true,
            result: { runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION }
          })
        },
        settings: {
          setActiveRuntimeEnvironmentPreference: async () => ({
            ...initial,
            activeRuntimeEnvironmentId: 'env-b',
            runtimePairingHttpsOnly: false
          })
        }
      }
    })
    callRuntimeRpcMock.mockImplementation(async () => {
      entered = true
      await gate
      return { settings: { worktreeVisibilityDefaults: { external: 'hide' } } }
    })
    useAppStore.setState({
      settings: initial,
      fetchRepos: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => []),
      fetchWorktreeLineage: vi.fn(async () => {}),
      fetchBrowserSessionProfiles: vi.fn(async () => {})
    })
    const switched = useAppStore.getState().setActiveRuntimeEnvironmentPreference('env-b')
    await vi.waitFor(() => expect(entered).toBe(true))
    invalidateHttpsOnlyWrites()
    useAppStore.setState((state) => ({
      settings: { ...state.settings!, runtimePairingHttpsOnly: true }
    }))
    release()
    await expect(switched).resolves.toBe(true)
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
    expect(useAppStore.getState().settings?.activeRuntimeEnvironmentId).toBe('env-b')
  })
  it('reconciles an invalidated write that commits after a rollback broadcast', async () => {
    const initial = { ...getDefaultSettings('/Users/test') }
    let main = { ...initial }
    let releaseHttpsOnly!: () => void
    const held = new Promise<void>((resolve) => (releaseHttpsOnly = resolve))
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => main,
          set: async (updates: Partial<GlobalSettings>) => {
            main = { ...main, ...updates }
            const snapshot = { ...main }
            if ('runtimePairingHttpsOnly' in updates) {
              await held
            }
            return snapshot
          }
        }
      }
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => [])
    })

    const write = useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: true })
    // Another window's failed enable rolls back and broadcasts false before this commit lands.
    invalidateHttpsOnlyWrites()
    useAppStore.setState((state) => ({
      settings: { ...state.settings!, runtimePairingHttpsOnly: false }
    }))
    releaseHttpsOnly()
    await write

    expect(main.runtimePairingHttpsOnly).toBe(true)
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
  })

  it('keeps a reconciled policy when an older non-policy remote save completes', async () => {
    const initial: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a',
      runtimePairingHttpsOnly: false
    }
    let releaseEnable!: () => void
    const enableGate = new Promise<void>((resolve) => (releaseEnable = resolve))
    let releaseRemote!: () => void
    const remoteGate = new Promise<void>((resolve) => (releaseRemote = resolve))
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => ({ ...initial, runtimePairingHttpsOnly: true }),
          set: async (updates: Partial<GlobalSettings>) => {
            await enableGate
            return { ...initial, ...updates }
          }
        }
      }
    })
    callRuntimeRpcMock.mockImplementation(async () => {
      await remoteGate
      return { settings: { worktreeVisibilityDefaults: { external: 'hide' } } }
    })
    useAppStore.setState({
      settings: initial,
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
    })

    const enable = useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: true })
    invalidateHttpsOnlyWrites()
    const remote = useAppStore
      .getState()
      .updateSettings({ worktreeVisibilityDefaults: { external: 'hide' } })
    releaseEnable()
    await enable
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
    releaseRemote()
    await remote

    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
  })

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

  it('reconciles HTTPS-only from a reply superseded by an unrelated update', async () => {
    const initial = { ...getDefaultSettings('/Users/test') }
    let main = { ...initial }
    let releaseHttpsOnly!: () => void
    const held = new Promise<void>((resolve) => (releaseHttpsOnly = resolve))
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => main,
          set: async (updates: Partial<GlobalSettings>) => {
            if ('runtimePairingHttpsOnly' in updates) {
              await held
            }
            main = { ...main, ...updates }
            return { ...main }
          }
        }
      }
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => [])
    })

    const httpsOnlyWrite = useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: true })
    await useAppStore.getState().updateSettings({ theme: 'light' })
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).not.toBe(true)

    releaseHttpsOnly()
    await httpsOnlyWrite

    expect(useAppStore.getState().settings).toMatchObject({
      theme: 'light',
      runtimePairingHttpsOnly: true
    })
  })

  it('ignores a stale HTTPS-only reply after the newer toggle already landed', async () => {
    const initial = { ...getDefaultSettings('/Users/test') }
    let main = { ...initial }
    let releaseHttpsOnly!: () => void
    const held = new Promise<void>((resolve) => (releaseHttpsOnly = resolve))
    let httpsOnlyWrites = 0
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => main,
          set: async (updates: Partial<GlobalSettings>) => {
            main = { ...main, ...updates }
            const snapshot = { ...main }
            if ('runtimePairingHttpsOnly' in updates && ++httpsOnlyWrites === 1) {
              await held
            }
            return snapshot
          }
        }
      }
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => [])
    })

    const olderWrite = useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: true })
    await useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: false })
    releaseHttpsOnly()
    await olderWrite

    expect(main.runtimePairingHttpsOnly).toBe(false)
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(false)
  })

  it('reconciles to the committed first toggle when the newer toggle fails', async () => {
    const initial = { ...getDefaultSettings('/Users/test') }
    let main = { ...initial }
    let releaseHttpsOnly!: () => void
    const held = new Promise<void>((resolve) => (releaseHttpsOnly = resolve))
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => main,
          set: async (updates: Partial<GlobalSettings>) => {
            if (updates.runtimePairingHttpsOnly === false) {
              throw new Error('save failed')
            }
            if ('runtimePairingHttpsOnly' in updates) {
              await held
            }
            main = { ...main, ...updates }
            return { ...main }
          }
        }
      }
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => [])
    })

    const committedWrite = useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: true })
    await useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: false })
    releaseHttpsOnly()
    await committedWrite

    expect(main.runtimePairingHttpsOnly).toBe(true)
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(true)
  })

  it('reconciles a committed local toggle from a combined update whose remote defaults fail', async () => {
    const initial: GlobalSettings = {
      ...getDefaultSettings('/Users/test'),
      activeRuntimeEnvironmentId: 'env-a'
    }
    let main: GlobalSettings = { ...initial }
    let releaseLocalWrite!: () => void
    const held = new Promise<void>((resolve) => (releaseLocalWrite = resolve))
    let localWriteEntered = false
    vi.stubGlobal('window', {
      api: {
        settings: {
          get: async () => main,
          set: async (updates: Partial<GlobalSettings>) => {
            if ('runtimePairingHttpsOnly' in updates) {
              localWriteEntered = true
              await held
            }
            main = { ...main, ...updates }
            return { ...main }
          }
        }
      }
    })
    callRuntimeRpcMock.mockImplementation(async () => {
      throw new Error('remote defaults failed')
    })
    useAppStore.setState({
      settings: initial,
      runtimeEnvironmentCatalogHydrated: true,
      hydrateRuntimeEnvironmentStatuses: vi.fn(async () => {}),
      fetchAllWorktrees: vi.fn(async () => []),
      worktreeVisibilityDefaultsByHost: { 'runtime:env-a': { external: 'hide' } },
      worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: 'env-a',
      worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: 'env-a'
    })

    const combinedWrite = useAppStore.getState().updateSettingsOrThrow({
      worktreeVisibilityDefaults: { external: 'hide' },
      runtimePairingHttpsOnly: true
    })
    await vi.waitFor(() => expect(localWriteEntered).toBe(true))
    await useAppStore.getState().updateSettings({ theme: 'light' })
    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).not.toBe(true)

    releaseLocalWrite()
    await expect(combinedWrite).rejects.toThrow('remote defaults failed')

    expect(main.runtimePairingHttpsOnly).toBe(true)
    expect(useAppStore.getState().settings).toMatchObject({
      theme: 'light',
      runtimePairingHttpsOnly: true
    })
  })
})
