// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SonnerModule from 'sonner'

type RpcCall = { target: unknown; method: string; params: unknown }

const rpc = vi.hoisted(() => {
  const calls: RpcCall[] = []
  return { calls }
})
const toastError = vi.hoisted(() => vi.fn())
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: unknown, method: string, params: unknown) => {
    rpc.calls.push({ target, method, params })
    if (method === 'files.browseServerDir') {
      return { resolvedPath: '/home/me', entries: [], pathFlavor: 'posix' }
    }
    throw new Error('stop after the add request is built')
  }
}))
const connectHost = vi.hoisted(() => vi.fn<(environmentId: string) => Promise<boolean>>())
vi.mock('@/components/status-bar/host-connections/runtime-environment-explicit-connect', () => ({
  connectRuntimeHostAndReloadProjects: connectHost
}))
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof SonnerModule>()
  return {
    ...actual,
    toast: new Proxy(actual.toast, {
      get: (target, key) => (key === 'error' ? toastError : Reflect.get(target, key))
    })
  }
})

import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'

const WSL_ENV = 'wsl-env'
const SERVER_ENV = 'server-env'
const pickDirectory = vi.fn<(args: { defaultPath?: string }) => Promise<string | null>>()
const pickFolder = vi.fn<() => Promise<string | null>>()
const addLocal = vi.fn<(args: { path: string; kind: string }) => Promise<{ error: string }>>()

function useDefaultHost({
  activeRuntimeEnvironmentId,
  wslRuntimeDefault = false,
  wslHostsSettingOn = true
}: {
  activeRuntimeEnvironmentId: string | null
  wslRuntimeDefault?: boolean
  wslHostsSettingOn?: boolean
}): void {
  useAppStore.setState({
    wslHostStatuses: {},
    wslHostServerFiles: 'unknown',
    wslBridgeOffline: false,
    settings: {
      ...getDefaultSettings('/home/me'),
      activeRuntimeEnvironmentId,
      experimentalWslHosts: wslHostsSettingOn,
      ...(wslRuntimeDefault
        ? { localWindowsRuntimeDefault: { kind: 'wsl', distro: 'ubuntu' } as const }
        : {})
    },
    runtimeEnvironments: [
      publicRuntimeEnvironment({
        id: WSL_ENV,
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      }),
      publicRuntimeEnvironment({ id: SERVER_ENV })
    ]
  })
}

function addRequests(): RpcCall[] {
  return rpc.calls.filter((call) => call.method === 'repo.add')
}

describe('one-click addRepo and WSL hosts', () => {
  const originalUserAgent = navigator.userAgent

  beforeEach(() => {
    rpc.calls.length = 0
    toastError.mockReset()
    pickDirectory.mockReset()
    pickFolder.mockReset()
    addLocal.mockReset()
    connectHost.mockReset()
    connectHost.mockResolvedValue(true)
    addLocal.mockResolvedValue({ error: 'stop after the local add request' })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca',
      configurable: true
    })
    vi.stubGlobal('api', { shell: { pickDirectory }, repos: { pickFolder, add: addLocal } })
    useDefaultHost({ activeRuntimeEnvironmentId: WSL_ENV })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true })
  })

  it('opens the picker in the distro and adds the Linux path on that host', async () => {
    pickDirectory.mockResolvedValue('\\\\wsl.localhost\\Ubuntu\\home\\me\\app')

    await useAppStore.getState().addRepo()

    expect(pickDirectory).toHaveBeenCalledWith({
      defaultPath: '\\\\wsl.localhost\\Ubuntu\\home\\me'
    })
    expect(pickFolder).not.toHaveBeenCalled()
    expect(addRequests()).toEqual([
      {
        target: { kind: 'environment', environmentId: WSL_ENV },
        method: 'repo.add',
        params: { path: '/home/me/app', kind: 'git' }
      }
    ])
  })

  it.each(['idle', 'distro-stopped'] as const)(
    'starts a %s host before picking, as after an outside `wsl --terminate`',
    async (state) => {
      useAppStore.setState({
        wslHostStatuses: {
          [WSL_ENV]: { environmentId: WSL_ENV, distro: 'Ubuntu', state, detail: null }
        }
      })
      pickDirectory.mockImplementation(async () => {
        expect(connectHost).toHaveBeenCalledWith(WSL_ENV, expect.any(String))
        return '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
      })

      await useAppStore.getState().addRepo()

      expect(connectHost).toHaveBeenCalledTimes(1)
      expect(addRequests()).toHaveLength(1)
    }
  )

  it('does not start a host that is already ready', async () => {
    useAppStore.setState({
      wslHostStatuses: {
        [WSL_ENV]: { environmentId: WSL_ENV, distro: 'Ubuntu', state: 'ready', detail: null }
      }
    })
    pickDirectory.mockResolvedValue(null)

    await useAppStore.getState().addRepo()

    expect(connectHost).not.toHaveBeenCalled()
    expect(pickDirectory).toHaveBeenCalledTimes(1)
  })

  it('tells a failed start and opens no picker', async () => {
    useAppStore.setState({
      wslHostStatuses: {
        [WSL_ENV]: { environmentId: WSL_ENV, distro: 'Ubuntu', state: 'idle', detail: null }
      }
    })
    connectHost.mockRejectedValue(new Error('wsl.exe failed'))

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('start Ubuntu'))
    expect(pickDirectory).not.toHaveBeenCalled()
    expect(addRequests()).toEqual([])
  })

  it('tells a failure while picking instead of returning null silently', async () => {
    pickDirectory.mockRejectedValue(new Error('dialog failed'))

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith('Failed to add project', {
      description: 'dialog failed',
      duration: expect.any(Number)
    })
  })

  it('maps a WSL Windows runtime default on this computer to its WSL host, not a bridge path', async () => {
    useDefaultHost({ activeRuntimeEnvironmentId: null, wslRuntimeDefault: true })
    pickDirectory.mockResolvedValue('\\\\wsl.localhost\\Ubuntu\\home\\me\\app')

    await useAppStore.getState().addRepo()

    expect(pickFolder).not.toHaveBeenCalled()
    expect(addRequests()).toEqual([
      {
        target: { kind: 'environment', environmentId: WSL_ENV },
        method: 'repo.add',
        params: { path: '/home/me/app', kind: 'git' }
      }
    ])
  })

  it('keeps the Windows picker when WSL hosts are switched off with the bridge offline', async () => {
    useDefaultHost({
      activeRuntimeEnvironmentId: null,
      wslRuntimeDefault: true,
      wslHostsSettingOn: false
    })
    useAppStore.setState({ wslBridgeOffline: true })
    pickFolder.mockResolvedValue(null)

    await useAppStore.getState().addRepo()

    expect(pickFolder).toHaveBeenCalledTimes(1)
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it('keeps the Windows picker when the runtime default distro host failed', async () => {
    useDefaultHost({ activeRuntimeEnvironmentId: null, wslRuntimeDefault: true })
    useAppStore.setState({
      wslHostStatuses: {
        [WSL_ENV]: { environmentId: WSL_ENV, distro: 'Ubuntu', state: 'failed', detail: null }
      }
    })
    pickFolder.mockResolvedValue(null)

    await useAppStore.getState().addRepo()

    expect(pickFolder).toHaveBeenCalledTimes(1)
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it('adds a Windows drive pick on this computer under the runtime default, without a refusal', async () => {
    useDefaultHost({ activeRuntimeEnvironmentId: null, wslRuntimeDefault: true })
    pickDirectory.mockResolvedValue('C:\\src\\app')

    await useAppStore.getState().addRepo()

    expect(addLocal).toHaveBeenCalledWith({ path: 'C:\\src\\app', kind: 'git' })
    expect(addRequests()).toEqual([])
    expect(toastError).not.toHaveBeenCalledWith(
      'Add Windows drive folders on this computer',
      expect.anything()
    )
  })

  it('keeps the Windows picker on this computer when the runtime default is Windows', async () => {
    useDefaultHost({ activeRuntimeEnvironmentId: null })
    pickFolder.mockResolvedValue(null)

    await useAppStore.getState().addRepo()

    expect(pickFolder).toHaveBeenCalledTimes(1)
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it('adds nothing and says nothing when the pick is cancelled', async () => {
    pickDirectory.mockResolvedValue(null)

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(toastError).not.toHaveBeenCalled()
    expect(addRequests()).toEqual([])
  })

  it('refuses a folder in another distro instead of adding a bridge path', async () => {
    pickDirectory.mockResolvedValue('\\\\wsl.localhost\\Debian\\home\\me\\app')

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith('That folder is in Debian, not Ubuntu.', {
      description: expect.any(String)
    })
    expect(addRequests()).toEqual([])
  })

  it('refuses a Windows drive pick on an explicit WSL default host and adds nothing', async () => {
    pickDirectory.mockResolvedValue('C:\\src\\app')

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith('Add Windows drive folders on this computer', {
      description: expect.stringContaining('C:\\src\\app')
    })
    expect(addRequests()).toEqual([])
    expect(addLocal).not.toHaveBeenCalled()
  })

  it('keeps the explicit-path refusal for a default host that is not WSL', async () => {
    useDefaultHost({ activeRuntimeEnvironmentId: SERVER_ENV })

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(pickDirectory).not.toHaveBeenCalled()
    expect(pickFolder).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith('Use Add Project to enter a path on the selected host.')
  })
})
