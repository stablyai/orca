import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  }
]

function stubApi(answers: boolean) {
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
  const wslHostPortAnswersOnLoopback = vi.fn(async () => answers)
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { portForwards: { ensure, wslHostPortAnswersOnLoopback } } }
  })
  return { ensure, wslHostPortAnswersOnLoopback }
}

beforeEach(() => {
  registerServerPortForwardStateAccessor(() => ({ runtimeEnvironments: environments }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  opened.urls = []
})

describe('openServerLoopbackInSystemBrowser', () => {
  // Mirrored networking: Windows localhost:3000 is the distro's server, so a forward would take 3001.
  it('opens a WSL host port Windows loopback reaches as is, without a forward', async () => {
    const { ensure } = stubApi(true)

    await openServerLoopbackInSystemBrowser('http://localhost:3000/app', 'wsl', null)

    expect(ensure).not.toHaveBeenCalled()
    expect(opened.urls).toEqual(['http://localhost:3000/app'])
  })

  it('opens a wildcard bind through 127.0.0.1', async () => {
    stubApi(true)

    await openServerLoopbackInSystemBrowser('http://0.0.0.0:3000/', 'wsl', null)

    expect(opened.urls).toEqual(['http://127.0.0.1:3000/'])
  })
})
