// E9: a browser tunnel to a WSL host its Orca stopped idle is never dialled, at start or on a
// reconnect: each dial spawns wsl.exe through the loopback bridge, which could boot the distro.
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ idleStopped: true, transports: vi.fn() }))
vi.mock('../../../wsl/host-lifecycle/wsl-host-idle-stop', () => ({
  isWslHostIdleStopped: () => mocks.idleStopped
}))
vi.mock('../../../ipc/runtime-environments/shared-host-folder-scope', () => ({
  subscribePreparedRemoteRuntimeTransport: mocks.transports
}))

const { PairedRuntimeBrowserNetworkRoute } = await import('./paired-runtime-browser-network-route')

it('refuses a tunnel to an idle-stopped WSL host without dialling it', async () => {
  const route = new PairedRuntimeBrowserNetworkRoute({
    environmentId: 'wsl:ubuntu',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no dial is reached.
    connection: {} as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the client id is read.
    lease: { browserHostClientId: 'client-1', authorityRuntimeId: 'runtime-1' } as never,
    executionHostRevision: 1
  })
  await expect(route.start()).rejects.toMatchObject({ code: 'runtime_idle_stopped' })
  expect(mocks.transports).not.toHaveBeenCalled()
})
