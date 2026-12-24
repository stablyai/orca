import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

const opened = vi.hoisted(() => ({ urls: new Array<string>() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Host'
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/lib/browser/navigation/http-link-routing', () => ({
  openSystemHttpLink: async (url: string) => {
    opened.urls.push(url)
  }
}))
vi.mock('./forwarded-url-system-browser-open', () => ({
  openForwardedUrlInSystemBrowser: async (url: string) => {
    opened.urls.push(url)
    return url
  }
}))

const { openServerLoopbackInSystemBrowser } = await import('./server-port-forward-open')
const { registerServerPortForwardStateAccessor } = await import('./server-port-forward-support')

const environments = [
  {
    id: 'wsl',
    orcadDeployment: { kind: 'wsl' as const, distro: 'Ubuntu', localPort: 1, remotePort: 2 }
  },
  { id: 'paired' }
]

function stubApi(shares: boolean) {
  const ensure = vi.fn(async (args: { environmentId: string; remotePort: number }) => ({
    entry: {
      id: 'pf-1',
      connectionId: args.environmentId,
      localPort: args.remotePort + 1,
      remoteHost: 'localhost',
      remotePort: args.remotePort
    },
    created: true
  }))
  const wslHostSharesLoopback = vi.fn(async () => shares)
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { portForwards: { ensure, wslHostSharesLoopback } } }
  })
  return { ensure, wslHostSharesLoopback }
}

beforeEach(() => {
  registerServerPortForwardStateAccessor(() => ({ runtimeEnvironments: environments }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  opened.urls = []
})

describe('openServerLoopbackInSystemBrowser', () => {
  // Mirrored mode: Windows localhost:3000 is the distro's port, up or not, so a forward would take 3001.
  it('opens a mirrored WSL host port as is, without a forward', async () => {
    const { ensure } = stubApi(true)

    await openServerLoopbackInSystemBrowser('http://127.0.0.1:3000/app', 'wsl', null)
    await openServerLoopbackInSystemBrowser('http://0.0.0.0:3000/', 'wsl', null)

    expect(ensure).not.toHaveBeenCalled()
    expect(opened.urls).toEqual(['http://127.0.0.1:3000/app', 'http://localhost:3000/'])
  })

  // Mirrored mode isn't documented to share ::1, so the forward still reaches it.
  it('forwards an IPv6 loopback literal of a mirrored WSL host', async () => {
    const { ensure, wslHostSharesLoopback } = stubApi(true)

    await openServerLoopbackInSystemBrowser('http://[::1]:3000/', 'wsl', null)

    expect(wslHostSharesLoopback).not.toHaveBeenCalled()
    expect(ensure).toHaveBeenCalledOnce()
  })

  it('forwards a WSL host port outside mirrored mode, as before', async () => {
    const { ensure } = stubApi(false)

    await openServerLoopbackInSystemBrowser('http://localhost:3000/', 'wsl', null)

    expect(ensure).toHaveBeenCalledWith({ environmentId: 'wsl', remotePort: 3000, verify: true })
    expect(opened.urls).toEqual(['http://localhost:3001/'])
  })

  it('never asks about sharing for a host that is not a WSL distro here', async () => {
    const { ensure, wslHostSharesLoopback } = stubApi(true)

    await openServerLoopbackInSystemBrowser('http://localhost:3000/', 'paired', null)

    expect(wslHostSharesLoopback).not.toHaveBeenCalled()
    expect(opened.urls).toEqual(['http://localhost:3001/'])
    expect(ensure).toHaveBeenCalledOnce()
  })

  it('says plainly that a web client cannot forward, instead of advising an update', async () => {
    vi.stubGlobal('window', { api: { runtimeEnvironments: {} } })

    await openServerLoopbackInSystemBrowser('http://localhost:8000/', 'paired', null)

    expect(opened.urls).toEqual([])
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't forward port 8000 from Host. Port forwarding is unavailable in the web client."
    )
  })
})
