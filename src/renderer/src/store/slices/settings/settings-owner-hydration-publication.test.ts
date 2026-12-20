import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'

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

  it('keeps the newest HTTPS-only toggle when an older reply lands last', async () => {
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
            if ('runtimePairingHttpsOnly' in updates && ++httpsOnlyWrites === 1) {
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

    const olderWrite = useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: true })
    await useAppStore.getState().updateSettings({ runtimePairingHttpsOnly: false })
    releaseHttpsOnly()
    await olderWrite

    expect(useAppStore.getState().settings?.runtimePairingHttpsOnly).toBe(false)
  })
})
