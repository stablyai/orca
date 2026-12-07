// @orca-isolated-worker -- vi.mock replaces the environment store the launch module imports.
// #49559: the service's launch connect, through its real gate (pending Remove) and status board.
import { describe, expect, it, vi } from 'vitest'
import type { WslHostDeploymentRecord } from '../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslHostConnector } from './wsl-host-connector-contract'
import { WslHostService } from './wsl-host-service'
import type * as ConnectionRecord from './wsl-host-connection-record'

const records = vi.hoisted((): { value: WslHostDeploymentRecord[] } => ({ value: [] }))
vi.mock('./wsl-host-connection-record', async (importOriginal) => ({
  ...(await importOriginal<typeof ConnectionRecord>()),
  readWslHostRecordsQuietly: async () => records.value
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => ({
    id,
    orcadDeployment: {
      kind: 'wsl',
      distro: id === 'wsl:debian' ? 'Debian' : 'Ubuntu',
      localPort: 1,
      remotePort: 2
    }
  })
}))

function host(distro: string, extra: Partial<WslHostDeploymentRecord> = {}) {
  return {
    kind: 'wsl' as const,
    distro,
    localPort: 1,
    remotePort: 2,
    environmentId: `wsl:${distro.toLowerCase()}`,
    createdAt: 1,
    ...extra
  }
}

describe('WslHostService.connectRunningHostsAtLaunch', () => {
  it('connects a running host, skips one whose Remove is pending, and runs once', async () => {
    records.value = [
      host('Ubuntu'),
      host('Debian', { pendingStop: { since: 1, reason: 'live', verdict: 'live' } })
    ]
    const connects: string[] = []
    const published: WslHostStatus[] = []
    const probes = { count: 0 }
    const service = new WslHostService({
      userDataPath: () => '/profile',
      isEnabled: () => true,
      hasServerFiles: () => true,
      publish: (status) => published.push(status),
      pairingChanged: () => {},
      ready: () => {},
      removed: () => {},
      deferUntilRunning: () => {},
      readRunningDistros: async () => {
        probes.count += 1
        return { status: 'confirmed', distros: ['Ubuntu', 'Debian'] }
      },
      readDistroId: async () => null
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what start and the launch read
    service.attach({
      adoptHolders: async () => {},
      get: () => null,
      isSettling: () => false,
      connect: async (distro: string) => {
        connects.push(distro)
        return {}
      }
    } as unknown as WslHostConnector)
    await service.start()
    await service.connectRunningHostsAtLaunch()
    await service.connectRunningHostsAtLaunch()
    expect(connects).toEqual(['Ubuntu'])
    expect(probes.count).toBe(1)
    expect(published.find((status) => status.environmentId === 'wsl:ubuntu')?.state).toBe(
      'connecting'
    )
    expect(published.find((status) => status.environmentId === 'wsl:debian')?.state).toBe('closed')
  })
})
