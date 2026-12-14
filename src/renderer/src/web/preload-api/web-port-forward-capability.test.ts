import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-cache', () => ({
  readCachedRuntimeEnvironmentCapability: () => true
}))

const { withFallback } = await import('./web-fallback-api')
const { createRuntimeEnvironmentsApi } = await import('./runtime/web-runtime-environments-api')
const { createSshApi } = await import('./host-capabilities/web-terminal-api')
const { registerServerPortForwardStateAccessor, serverForwardsPorts, sshForwardsPorts } =
  await import('@/lib/workspace-ports/server-port-forward-support')

afterEach(() => {
  vi.unstubAllGlobals()
})

// A browser cannot listen on a local port, so the web client must not claim it forwards a host's ports (#61841).
describe('web client port forwarding capability', () => {
  it('reports no paired-server or SSH port forwarding through the fallback proxy', () => {
    vi.stubGlobal('window', {
      api: withFallback(
        { runtimeEnvironments: createRuntimeEnvironmentsApi(), ssh: createSshApi() },
        []
      )
    })
    registerServerPortForwardStateAccessor(() => ({
      runtimeEnvironments: [{ id: 'paired' }],
      sshTargetLabels: new Map([['ssh-1', 'Box']])
    }))

    expect(serverForwardsPorts('paired')).toBe(false)
    expect(sshForwardsPorts('ssh-1')).toBe(false)
  })
})
