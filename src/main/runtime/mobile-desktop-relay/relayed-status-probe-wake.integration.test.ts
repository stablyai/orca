// E9: `orca status` on a relayed WSL host may wake a host Orca stopped idle at most once per
// interval. The desktop's own grant syncs for that CLI (on open, and again when it disconnects)
// are bookkeeping, not a person's call: they must not reset that allowance, or every status probe
// wakes the host again (QA: woken at 9 and 7 minute intervals by `orca status` alone).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  DelegatedMobileDeviceSyncParamsSchema
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { PAIRING_OFFER_VERSION } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import {
  isWslHostIdleStopped,
  noteWslHostIdleStop,
  wakeWslHostAfterIdleStop
} from '../../wsl/host-lifecycle/wsl-host-idle-stop'
import type { WslOrcadConnection } from '../../wsl/orcad/wsl-orcad-connection-types'
import { phoneWakeFor, WslHostPhoneGate } from '../../wsl/host-lifecycle/wsl-host-phone-reach'
import type { RpcRequest } from '../rpc/core'
import type { AuthenticatedMobileSocket } from '../rpc/mobile/mobile-socket-wiring'
import { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { relayRuntimeClientCall } from '../rpc/server/runtime-client-relay-dispatch'
import { MobileDesktopRelay } from './mobile-desktop-relay'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { RelayedPhoneServers } from './relayed-phone-servers'
import { RelayedRuntimeClients } from './relayed-runtime-clients'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

const ENVIRONMENT_ID = 'wsl-status-probe'
const MINUTE = 60_000

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  dirs.splice(0).forEach((dir) => removeTreeSync(dir))
})

const wslHost: MobileDesktopRelayHost = {
  environmentId: ENVIRONMENT_ID,
  fence: 'fence',
  // Nothing listens: the link's socket fails after preparation and the grant sync have run.
  pairing: {
    v: PAIRING_OFFER_VERSION,
    endpoint: 'ws://127.0.0.1:1',
    deviceToken: 't',
    publicKeyB64: 'k'
  }
}

const bridge: WslOrcadConnection = {
  distro: 'Ubuntu',
  environmentId: ENVIRONMENT_ID,
  localPort: 4000,
  remotePort: 5000,
  fullVersion: '1.0.0',
  pid: 1,
  linuxUser: null,
  defaultLinuxUser: null,
  pairingOffer: '',
  deferredUpdate: null,
  close: async () => {}
}

/** The Windows desktop relaying its WSL host to a paired Mac CLI, with the real phone gate. */
function windowsDesktop() {
  const userData = mkdtempSync(join(tmpdir(), 'orca-relayed-status-probe-'))
  dirs.push(userData)
  const registry = new DeviceRegistry(userData)
  const mac = registry.addDevice('Mac', 'runtime')
  const clients = new RelayedRuntimeClients()
  const wakes: string[] = []
  const syncs: number[] = []
  const gate = new WslHostPhoneGate({
    statuses: () => [],
    records: () => [{ environmentId: ENVIRONMENT_ID, distro: 'Ubuntu' }],
    // Its bridge serves while the host runs (its orcad's close on idle stop takes it down).
    connector: {
      get: () => (isWslHostIdleStopped(ENVIRONMENT_ID) ? null : bridge),
      reachability: async () => 'available'
    },
    isEnabled: () => true,
    hasServerFiles: () => true,
    wakeIdleStopped: async (environmentId) => {
      wakes.push(environmentId)
      await wakeWslHostAfterIdleStop(environmentId, async () => {})
      return true
    }
  })
  // As runtime-environment-mobile-relay-hosts prepares them: a link's opening request and every
  // non-status call reach the gate with their wake class; a status call is checked without one.
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    isOwnWslHost: async (environmentId) => environmentId === ENVIRONMENT_ID,
    resolve: async (environmentId, method, _signal, background) => {
      await gate.requireRunningWithoutStart(environmentId, phoneWakeFor(method, background))
      return wslHost
    },
    call: async (host, method, params, options) => {
      await gate.requireRunningWithoutStart(
        host.environmentId,
        method === 'status.get' ? 'never' : phoneWakeFor(method, options?.background === true)
      )
      const meta = { runtimeId: 'wsl-runtime' }
      if (method === 'status.get') {
        const capabilities = [
          DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
          DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY
        ]
        return { id: 's', ok: true, result: { capabilities }, _meta: meta }
      }
      expect(method).toBe(DELEGATED_MOBILE_DEVICE_SYNC_METHOD)
      const phones = DelegatedMobileDeviceSyncParamsSchema.parse(params).phones
      syncs.push(phones.length)
      const devices = phones.map((phone) => ({
        phoneKey: phone.phoneKey,
        deviceId: `host-${phone.phoneKey}`,
        token: `token-${phone.phoneKey}`
      }))
      return { id: 'r', ok: true, result: { devices }, _meta: meta }
    },
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => false })
  }
  const relay = new MobileDesktopRelay({
    hosts,
    listPhones: (environmentId) =>
      clients.listFor(environmentId, registry.listDevices(), 'Windows'),
    runtimeClients: clients,
    relayedPhoneServers: new RelayedPhoneServers(userData),
    allocateStreamId: () => 1,
    nativeChatDefault: () => false,
    sourceControlAiSettings: () => ({ sourceControlAi: undefined }),
    phoneConnectionMode: () => 'automatic'
  })

  /** One `orca status` run: a fresh CLI connection sends the probe, reads its answer and exits. */
  async function orcaStatus(connectionId: string): Promise<unknown> {
    const replies: string[] = []
    const syncsBefore = syncs.length
    const socket = {
      connectionId,
      ws: { readyState: 1, OPEN: 1 },
      device: { clientId: 'c'.repeat(48) },
      clientCapabilities: []
    }
    const request: RpcRequest = {
      id: 'status',
      authToken: 'd',
      method: 'status.get',
      executionHost: `runtime:${encodeURIComponent(ENVIRONMENT_ID)}`
    }
    await relayRuntimeClientCall(
      {
        relay,
        clients,
        methodPolicy: async () => ({ permission: 'workspace' }),
        buildError: (id, code, message) => ({
          id,
          ok: false,
          error: { code, message },
          _meta: { runtimeId: 'windows' }
        })
      },
      {
        request,
        raw: JSON.stringify(request),
        reply: (response) => void replies.push(response),
        sendBinary: () => {},
        device: mac,
        callerScope: { kind: 'runtime-paired', grants: [] },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay reads only these fields of the CLI's socket.
        authenticatedSocket: socket as unknown as AuthenticatedMobileSocket
      }
    )
    await vi.waitFor(() => expect(replies).toHaveLength(1), { timeout: 5_000 })
    const answer: unknown = JSON.parse(replies[0]!)
    // A link that got as far as its grants synced the CLI in; on exit it is synced out again.
    const openSynced = syncs.length > syncsBefore
    relay.closePhoneConnection(connectionId)
    if (openSynced) {
      await vi.waitFor(() => expect(syncs.at(-1)).toBe(0))
    }
    return answer
  }

  return { relay, wakes, syncs, orcaStatus }
}

describe('`orca status` on a relayed WSL host Orca stopped idle', () => {
  it('wakes it at most once per interval, whatever the desktop syncs for the CLI', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-12T22:32:00Z'))
    const desktop = windowsDesktop()
    noteWslHostIdleStop(ENVIRONMENT_ID)

    await desktop.orcaStatus('cli-1')
    expect(desktop.wakes).toEqual([ENVIRONMENT_ID])
    // The CLI was synced in when its link opened, and out again when it disconnected.
    expect(desktop.syncs).toEqual([1, 0])

    // Five idle minutes later orcad stops the host again; the next probe comes at 22:41.
    noteWslHostIdleStop(ENVIRONMENT_ID)
    vi.setSystemTime(new Date('2026-12-12T22:41:00Z'))
    const refused = await desktop.orcaStatus('cli-2')
    expect(desktop.wakes).toHaveLength(1)
    expect(refused).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })

    // Past the interval, a probe may wake it once more.
    vi.setSystemTime(Date.now() + 15 * MINUTE)
    await desktop.orcaStatus('cli-3')
    expect(desktop.wakes).toHaveLength(2)
    desktop.relay.dispose()
  })
})
