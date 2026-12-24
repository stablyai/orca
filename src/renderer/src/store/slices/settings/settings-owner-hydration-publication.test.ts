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

it('keeps a published server preference when an unrelated save returns an older snapshot', async () => {
  const settings = { ...getDefaultSettings('/Users/test'), pairedRuntimeDirectServerIds: ['a'] }
  const previous = useAppStore.getState().settings
  const first = Promise.withResolvers<GlobalSettings>()
  const second = Promise.withResolvers<GlobalSettings>()
  const set = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  vi.stubGlobal('window', { api: { settings: { set } } })
  try {
    useAppStore.setState({ settings })
    const superseded = useAppStore.getState().updateSettingsOrThrow({ theme: 'light' })
    const saving = useAppStore.getState().updateSettingsOrThrow({ theme: 'dark' })
    useAppStore.setState({ settings: { ...settings, pairedRuntimeDirectServerIds: ['b'] } })
    second.resolve({ ...settings, theme: 'dark' })
    await saving
    first.resolve({ ...settings, theme: 'light' })
    await superseded
    expect(useAppStore.getState().settings).toMatchObject({
      theme: 'dark',
      pairedRuntimeDirectServerIds: ['b']
    })
  } finally {
    useAppStore.setState({ settings: previous })
    vi.unstubAllGlobals()
  }
})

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
