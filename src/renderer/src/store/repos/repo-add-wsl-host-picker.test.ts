// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SonnerModule from 'sonner'

type RpcCall = { target: unknown; method: string; params: unknown }

const rpc = vi.hoisted(() => {
  const calls: RpcCall[] = []
  return { calls }
})
const toastError = vi.hoisted(() => vi.fn())
const toastLoading = vi.hoisted(() => vi.fn(() => 'starting-toast'))
const toastDismiss = vi.hoisted(() => vi.fn())
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: unknown, method: string, params: unknown) => {
    rpc.calls.push({ target, method, params })
    if (method === 'files.browseServerDir') {
      return { resolvedPath: '/home/me', entries: [], pathFlavor: 'posix' }
    }
    throw new Error('stop after the add request is built')
  }
}))
const connectHost = vi.hoisted(() =>
  vi.fn<(environmentId: string, failureMessage?: string | null) => Promise<boolean>>()
)
vi.mock('@/components/status-bar/host-connections/runtime-environment-explicit-connect', () => ({
  connectRuntimeHostAndReloadProjects: connectHost
}))
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof SonnerModule>()
  return {
    ...actual,
    toast: new Proxy(actual.toast, {
      get: (target, key) =>
        key === 'error'
          ? toastError
          : key === 'loading'
            ? toastLoading
            : key === 'dismiss'
              ? toastDismiss
              : Reflect.get(target, key)
    })
  }
})

import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { WslHostStatus } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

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
    toastLoading.mockClear()
    toastDismiss.mockReset()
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

  function setHostStatus(state: WslHostStatus['state'] | undefined, removalPending = false): void {
    useAppStore.setState({
      wslHostStatuses: state
        ? {
            [WSL_ENV]: {
              environmentId: WSL_ENV,
              distro: 'Ubuntu',
              state,
              detail: null,
              ...(removalPending ? { removalPending: true } : {})
            }
          }
        : {}
    })
  }

  it.each(['idle', 'distro-stopped', 'connecting', undefined] as const)(
    'starts a host whose status is %s before picking, as after an outside `wsl --terminate`',
    async (state) => {
      setHostStatus(state)
      pickDirectory.mockImplementation(async () => {
        expect(connectHost).toHaveBeenCalledWith(WSL_ENV, expect.any(String))
        expect(toastLoading).toHaveBeenCalledWith('Starting Ubuntu…')
        expect(toastDismiss).toHaveBeenCalledWith('starting-toast')
        return '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
      })

      await useAppStore.getState().addRepo()

      expect(connectHost).toHaveBeenCalledTimes(1)
      expect(addRequests()).toHaveLength(1)
    }
  )

  it('does not start a host that is already ready', async () => {
    setHostStatus('ready')
    pickDirectory.mockResolvedValue(null)

    await useAppStore.getState().addRepo()

    expect(connectHost).not.toHaveBeenCalled()
    expect(toastLoading).not.toHaveBeenCalled()
    expect(pickDirectory).toHaveBeenCalledTimes(1)
  })

  it('opens no picker when the start fails, and dismisses the pending toast', async () => {
    setHostStatus('idle')
    connectHost.mockResolvedValue(false)

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    // The start is told to report its failure (a message, not null).
    expect(connectHost).toHaveBeenCalledWith(WSL_ENV, expect.stringContaining('start Ubuntu'))
    expect(toastDismiss).toHaveBeenCalledWith('starting-toast')
    expect(pickDirectory).not.toHaveBeenCalled()
    expect(addRequests()).toEqual([])
  })

  it('tells a start that throws, and dismisses the pending toast', async () => {
    setHostStatus('idle')
    connectHost.mockRejectedValue(new Error('wsl.exe failed'))

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('start Ubuntu'))
    expect(toastDismiss).toHaveBeenCalledWith('starting-toast')
    expect(pickDirectory).not.toHaveBeenCalled()
  })

  it.each([
    [
      'server files are missing',
      { wslHostServerFiles: 'missing' as const },
      'server files missing'
    ],
    [
      'WSL hosts are off with the bridge offline',
      { wslBridgeOffline: true, wslHostsSettingOn: false },
      'turned off'
    ]
  ])(
    'tells why a default WSL host cannot run when %s, without a Start',
    async (_, gate, reason) => {
      useDefaultHost({
        activeRuntimeEnvironmentId: WSL_ENV,
        wslHostsSettingOn: !('wslHostsSettingOn' in gate)
      })
      useAppStore.setState({
        wslHostServerFiles: 'wslHostServerFiles' in gate ? gate.wslHostServerFiles : 'present',
        wslBridgeOffline: 'wslBridgeOffline' in gate
      })

      await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

      expect(toastError).toHaveBeenCalledWith('Failed to add project', {
        description: expect.stringContaining(reason),
        duration: expect.any(Number)
      })
      expect(connectHost).not.toHaveBeenCalled()
      expect(pickDirectory).not.toHaveBeenCalled()
    }
  )

  it('tells a default WSL host whose removal did not finish, without a Start', async () => {
    setHostStatus('closed', true)

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith('Failed to add project', {
      description: 'Removal didn’t finish',
      duration: expect.any(Number)
    })
    expect(connectHost).not.toHaveBeenCalled()
  })

  it('tells a failure while picking instead of returning null silently', async () => {
    pickDirectory.mockRejectedValue(
      new Error("Error invoking remote method 'shell:pickDirectory': Error: dialog failed")
    )

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith('Failed to add project', {
      description: 'dialog failed',
      duration: expect.any(Number)
    })
  })

  it('drops the IPC wrapper from a rejected local add', async () => {
    addLocal.mockRejectedValue(
      new Error(
        "Error invoking remote method 'repos:add': Error: EACCES: permission denied, scandir '/root'"
      )
    )

    await expect(
      useAppStore.getState().addRepoPath('/root/project', 'folder', { runtimeEnvironmentId: null })
    ).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith('Failed to add project', {
      description: "EACCES: permission denied, scandir '/root'",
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
