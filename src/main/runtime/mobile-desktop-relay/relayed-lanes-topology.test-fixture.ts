// Two real servers on real sockets: a WSL host, and the desktop that relays paired clients to it.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RUNTIME_BINARY_CHANNELS_CAPABILITY } from '../../../shared/remote-runtime/protocol/runtime-binary-channel'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import {
  decodeTerminalStreamFrame,
  type TerminalStreamFrame
} from '../../../shared/terminal/stream/terminal-stream-protocol'
import { OrcaRuntimeService } from '../orca-runtime'
import type { RpcAnyMethodDeclaration } from '../rpc/core'
import { STATUS_METHODS } from '../rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../rpc/methods/pairing/pairing'
import { TERMINAL_MULTIPLEX_METHODS } from '../rpc/methods/terminal/terminal-multiplex-method'
import { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { connectPhone, pair } from './mobile-desktop-relay-phone.test-fixture'

// The relaying desktop names its installation from userData when it syncs delegated devices.
const userData = mkdtempSync(join(tmpdir(), 'orca-relayed-lanes-app-'))
setAppEnvironment({
  getPath: () => userData,
  getAppPath: () => userData,
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

type Cleanups = (() => Promise<void> | void)[]

export async function startRelayTopology(
  cleanups: Cleanups,
  options: {
    methods?: readonly RpcAnyMethodDeclaration[]
    ownsHost?: () => Promise<void>
    hostRuntime?: OrcaRuntimeService
  } = {}
) {
  async function startServer(runtime = new OrcaRuntimeService()) {
    const server = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath: mkdtempSync(join(tmpdir(), 'orca-relayed-lanes-')),
      methods: [
        ...STATUS_METHODS,
        ...PAIRING_METHODS,
        ...TERMINAL_MULTIPLEX_METHODS,
        ...(options.methods ?? [])
      ],
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    cleanups.push(() => server.stop())
    return server
  }

  const host = await startServer(options.hostRuntime)
  const desktop = await startServer()
  const pairing = pair(host, 'runtime', 'Windows desktop')
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    isOwnWslHost: async (environmentId) => (await options.ownsHost?.(), environmentId === 'env-1'),
    resolve: async (environmentId) =>
      environmentId === 'env-1' ? { environmentId, fence: pairing.endpoint, pairing } : null,
    call: (_host, method, params) =>
      sendRemoteRuntimeRequestOnOwnSocket(
        pairedRuntimeConnectionFromOffer(pairing),
        method,
        params,
        5_000
      ),
    enforceUpdaterPolicy: async () => ({
      kind: 'respond' as const,
      response: {
        id: 'policy',
        ok: true as const,
        result: { checked: 'by-policy' },
        _meta: { runtimeId: 'desktop' }
      }
    }),
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  }
  desktop.setMobileDesktopRelayHosts(hosts)
  // What the host's own router is handed, per frame, on any connection.
  const atHost: TerminalStreamFrame[] = []
  const router = host['parts'].binaryStreams['router']
  const dispatch = router.dispatch.bind(router)
  vi.spyOn(router, 'dispatch').mockImplementation((connectionId, bytes) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame) {
      atHost.push(frame)
    }
    dispatch(connectionId, bytes)
  })
  const client = (name: string) =>
    connectPhone(desktop, name, cleanups, {
      scope: 'runtime',
      clientCapabilities: [RUNTIME_BINARY_CHANNELS_CAPABILITY]
    })
  const relayLinks = () => [...desktop['parts'].serverRelay.relay!['links'].values()]
  return { desktop, atHost, client, relayLinks }
}
