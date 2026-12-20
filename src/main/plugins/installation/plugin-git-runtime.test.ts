import { afterEach, expect, it, vi } from 'vitest'
import type { IpcHandleListener } from '../../ipc/lazy-ipc-handle-group'
import {
  registerPluginMarketplaceHandlers,
  type PluginMarketplaceHandlerServices
} from '../../ipc/plugins/plugin-marketplaces'
import type { PluginService } from '../plugin-service'
import { isWslUserActFor } from '../../wsl/discovery/wsl-user-act-scope'
import {
  configurePluginGitProfile,
  pluginGitRuntime,
  runWithPluginGitUserAct,
  withPluginGitRuntime
} from './plugin-git-runtime'

vi.mock('electron', () => ({ ipcMain: {} }))

const state = vi.hoisted(() => ({
  fallback: 'Alpine',
  host: false,
  missing: false,
  stopped: true,
  records: [
    { environmentId: 'wsl:ubuntu-22.04', distro: 'Ubuntu-22.04' },
    { environmentId: 'wsl:debian', distro: 'Debian' }
  ]
}))
vi.mock('@orca/process-host/windows-path-executable', () => ({
  resolveWindowsPathExecutableIfPresent: () => (state.host ? 'git.exe' : null)
}))
vi.mock('../../git/command-runner/host-routing/windows-host-git-environment', () => ({
  awaitWindowsHostGitEnvironmentReady: async () => {}
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-registry', () => ({
  readWslHostDeployments: async () => ({ deployments: state.records })
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', () => ({
  resolveWslDistroName: async (name: string) => name
}))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', () => ({
  listConfirmedRunningWslDistros: async () => ['Debian'],
  noteWslDistroWoken: () => {}
}))
vi.mock('../../wsl/discovery/wsl-background-exec-gate', () => ({
  blockedWslDistroForExec: async (distro: string) =>
    state.stopped && !isWslUserActFor(distro) ? { state: 'stopped', distro } : null
}))
vi.mock('../../git/command-runner/host-routing/wsl-command-resolution', () => ({
  defaultWslCliDistroAsync: async () => state.fallback
}))
vi.mock('../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async ({ script }: { script: string }) => {
    if (!script.includes('LC_ALL=C command -v git')) {
      throw new Error('unverified Git')
    }
    return { code: state.missing ? 42 : 0, environmentResolved: true }
  }
}))
const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  state.host = false
  state.missing = false
  state.stopped = true
  state.fallback = 'Alpine'
  configurePluginGitProfile(undefined)
})
it('scopes wake permission to an encoded preferred runtime and rechecks missing binaries', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  let host = 'runtime:wsl%3Aubuntu-22.04'
  configurePluginGitProfile({ userDataPath: 'test', defaultHost: () => host })
  const read = () => withPluginGitRuntime(async () => pluginGitRuntime().wslDistro)
  await expect(read()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED', distro: 'Ubuntu-22.04' })
  expect(await runWithPluginGitUserAct(read)).toBe('Ubuntu-22.04')
  await expect(read()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  state.stopped = false
  host = 'local'
  expect(await read()).toBe('Debian')
  configurePluginGitProfile(undefined)
  state.missing = true
  await expect(read()).rejects.toMatchObject({ code: 'plugin_catalog_windows_git_missing' })
  state.missing = false
  expect(await read()).toBe('Alpine')
  state.host = true
  expect(await read()).toBeUndefined()
})

it('shares a successful Git probe across distro casing while retaining the selected spelling', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  state.stopped = false
  const read = () => withPluginGitRuntime(async () => pluginGitRuntime().wslDistro)
  state.fallback = 'Fedora'
  expect(await read()).toBe('Fedora')
  state.missing = true
  state.fallback = 'FEDORA'
  expect(await read()).toBe('FEDORA')
})

function previewStub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preview reads only installer.preview and ignores the event and plugin service.
  return value as T
}

it('allows marketplace preview to wake its distro without granting later background reads', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  state.fallback = 'Preview'
  const handlers = new Map<string, IpcHandleListener>()
  const preview = () => withPluginGitRuntime(async () => isWslUserActFor('Preview'))
  registerPluginMarketplaceHandlers(
    previewStub<PluginService>({}),
    previewStub<PluginMarketplaceHandlerServices>({ installer: { preview } }),
    () => {
      throw new Error('unexpected settings read')
    },
    async () => {},
    {
      handle: (name, handler) => {
        handlers.set(name, handler)
      }
    }
  )
  const invoke = handlers.get('plugins:previewMarketplacePlugin')!
  expect(
    await invoke(previewStub<Parameters<IpcHandleListener>[0]>({}), {
      marketplaceSourceId: 'a'.repeat(32),
      pluginKey: 'acme.theme'
    })
  ).toBe(true)
  await expect(preview()).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
})
