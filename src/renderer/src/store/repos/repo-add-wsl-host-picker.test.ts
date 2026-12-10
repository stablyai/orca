// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type RpcCall = { target: unknown; method: string; params: unknown }

const rpc = vi.hoisted(() => {
  const calls: RpcCall[] = []
  return { calls }
})
vi.mock('../../runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: unknown, method: string, params: unknown) => {
    rpc.calls.push({ target, method, params })
    if (method === 'files.browseServerDir') {
      return { resolvedPath: '/home/me', entries: [], pathFlavor: 'posix' }
    }
    throw new Error('stop after the add request is built')
  }
}))

import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'

const WSL_ENV = 'wsl-env'
const pickDirectory = vi.fn<(args: { defaultPath?: string }) => Promise<string | null>>()
const pickFolder = vi.fn<() => Promise<string | null>>()

function useWslDefaultHost(): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/me'), activeRuntimeEnvironmentId: WSL_ENV },
    runtimeEnvironments: [
      publicRuntimeEnvironment({
        id: WSL_ENV,
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      })
    ]
  })
}

describe('addRepo with a WSL host as the default host', () => {
  const originalUserAgent = navigator.userAgent

  beforeEach(() => {
    rpc.calls.length = 0
    pickDirectory.mockReset()
    pickFolder.mockReset()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca',
      configurable: true
    })
    vi.stubGlobal('api', { shell: { pickDirectory }, repos: { pickFolder } })
    useWslDefaultHost()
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
    expect(rpc.calls.at(-1)).toEqual({
      target: { kind: 'environment', environmentId: WSL_ENV },
      method: 'repo.add',
      params: { path: '/home/me/app', kind: 'git' }
    })
  })

  it('adds nothing when the pick is cancelled', async () => {
    pickDirectory.mockResolvedValue(null)

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(rpc.calls.map((call) => call.method)).not.toContain('repo.add')
  })

  it('refuses a folder in another distro instead of adding a bridge path', async () => {
    pickDirectory.mockResolvedValue('\\\\wsl.localhost\\Debian\\home\\me\\app')

    await expect(useAppStore.getState().addRepo()).resolves.toBeNull()

    expect(pickDirectory).toHaveBeenCalledTimes(1)
    expect(rpc.calls.map((call) => call.method)).not.toContain('repo.add')
  })
})
