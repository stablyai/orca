// mobileRelay.hosts.list names the desktop's own WSL hosts by distro: a paired client lists those
// (and only those) as hosts it reaches through this desktop.
import { expect, it } from 'vitest'
import { z } from 'zod'
import { DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcContext } from '../../core'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from '../../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from '../../../mobile-desktop-relay/mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from '../../../mobile-desktop-relay/on-demand-server-worktree-rows'
import { MOBILE_RELAY_HOSTS_METHODS } from './mobile-relay-hosts'

const listMethod = MOBILE_RELAY_HOSTS_METHODS.find(
  (entry) => entry.name === MOBILE_RELAY_HOSTS_LIST_METHOD
)!
const Hosts = z.object({
  hosts: z.array(z.looseObject({ hostId: z.string(), wsl: z.unknown().optional() }))
})

const answered = (capabilities: string[]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only the answered capabilities and protocol.
  ({
    status: {
      capabilities,
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
    },
    checkedAt: 1
  }) as unknown as RuntimeEnvironmentStatus

it('lists each WSL host with its distro, flags one too old for relayed clients, and no other server', async () => {
  const listing: MobileDesktopRelayListing = {
    environments: [
      {
        id: 'wsl-ubuntu',
        name: 'Ubuntu',
        pairingRevision: 1,
        runtimeId: 'rt-wsl',
        wslDistro: 'Ubuntu'
      },
      {
        id: 'wsl-old',
        name: 'Old',
        pairingRevision: 1,
        runtimeId: 'rt-old',
        wslDistro: 'Debian'
      },
      { id: 'build-box', name: 'Build box', pairingRevision: 1, runtimeId: 'rt-box' }
    ],
    // The current WSL host mints relayed clients' devices; the older one never has.
    statusByEnvironmentId: new Map([
      ['wsl-ubuntu', answered([DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY])],
      ['wsl-old', answered([])]
    ]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing reads only list.
  const hosts = { list: () => listing } as unknown as MobileDesktopRelayHosts
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows: new OnDemandServerWorktreeRows(hosts),
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
  const ctx = { clientCapabilities: [], mobileRelayHosts: catalog } as unknown as RpcContext
  const listed = Hosts.parse(await listMethod.handler(undefined, ctx)).hosts
  expect(listed.map(({ hostId, wsl }) => ({ hostId, wsl }))).toEqual([
    { hostId: 'runtime:wsl-ubuntu', wsl: { distro: 'Ubuntu' } },
    { hostId: 'runtime:wsl-old', wsl: { distro: 'Debian', clientsNeedUpdate: true } },
    { hostId: 'runtime:build-box', wsl: undefined }
  ])
})
