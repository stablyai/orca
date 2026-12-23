import type { Translate } from '@/i18n/use-translate'
import { classifyRuntimeEnvironmentHost } from '../../../../shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  runtimeHostConnectionStateForEntry,
  runtimeStatusForOverall
} from '../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { classifyRemotePairingHostname } from '../../../../shared/remote-runtime/pairing/remote-pairing-address'
import { isRuntimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { QuiboComputerConnection, QuiboComputerTransport } from './quibo-shell-types'

const TRANSPORT_LABEL: Record<QuiboComputerTransport, string> = {
  local: 'this Mac',
  ssh: 'SSH',
  tailnet: 'Tailscale',
  wsl: 'WSL',
  relay: 'relay',
  lan: 'local network',
  network: 'network'
}

export function computerTransport(environment: PublicKnownRuntimeEnvironment): {
  transport: QuiboComputerTransport
  address: string | null
} {
  const host = classifyRuntimeEnvironmentHost(environment)
  const endpoint =
    environment.endpoints.find((e) => e.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  if (!endpoint || isRuntimeRelayEndpoint(endpoint.endpoint)) {
    return { transport: host.kind === 'network' ? 'relay' : host.kind, address: null }
  }
  let hostname: string | null = null
  try {
    hostname = new URL(endpoint.endpoint).hostname
  } catch {
    hostname = null
  }
  // A tunnel ends on this computer, so its loopback address is not the other one's.
  if (hostname && classifyRemotePairingHostname(hostname) === 'loopback') {
    hostname = null
  }
  if (host.kind !== 'network') {
    return { transport: host.kind, address: hostname }
  }
  if (!hostname) {
    return { transport: 'network', address: null }
  }
  const kind = classifyRemotePairingHostname(hostname)
  const tailnet =
    kind === 'tailscale' || kind === 'vpn' || hostname.toLowerCase().endsWith('.ts.net')
  return {
    transport: tailnet ? 'tailnet' : kind === 'lan' ? 'lan' : 'network',
    address: hostname
  }
}

export function computerConnection(
  status: RuntimeEnvironmentStatus | undefined
): QuiboComputerConnection {
  const state = runtimeHostConnectionStateForEntry(status)
  const overall = runtimeStatusForOverall(state)
  if (overall !== 'connecting') {
    return overall === 'connected' ? 'connected' : 'offline'
  }
  return state === 'reconnecting' || lastVerifiedRuntimeStatus(status) !== null
    ? 'reconnecting'
    : 'connecting'
}

/** The runtime retries a lost link forever, so past the grace time the computer reads offline. */
export function settledComputerConnection(
  connection: QuiboComputerConnection,
  graceOver: boolean
): QuiboComputerConnection {
  return connection === 'reconnecting' && graceOver ? 'offline' : connection
}

/** `id=connection` pairs, stable across status updates that do not change any host's verdict. */
export function computerConnectionSignature(
  statuses: ReadonlyMap<string, RuntimeEnvironmentStatus> | undefined
): string {
  const pairs: string[] = []
  for (const [id, status] of statuses ?? []) {
    pairs.push(`${encodeURIComponent(id)}=${computerConnection(status)}`)
  }
  return pairs.sort().join('&')
}

export function parseComputerConnectionSignature(
  signature: string
): Map<string, QuiboComputerConnection> {
  const byId = new Map<string, QuiboComputerConnection>()
  for (const pair of signature ? signature.split('&') : []) {
    const at = pair.lastIndexOf('=')
    byId.set(decodeURIComponent(pair.slice(0, at)), pair.slice(at + 1) as QuiboComputerConnection)
  }
  return byId
}

const CONNECTION_DOT: Record<QuiboComputerConnection, string> = {
  connected: 'bg-[#34d399]',
  connecting: 'bg-[#f59e0b]',
  reconnecting: 'bg-[#f59e0b]',
  offline: 'bg-[#71717a]'
}

export function computerDotClass(connection: QuiboComputerConnection): string {
  return CONNECTION_DOT[connection]
}

export type ComputerEngineState = 'online' | 'checking' | 'reconnecting' | 'unreachable' | 'offline'

/** A health reading can outlive the connection, so it only counts while the computer is connected. */
export function computerEngineState(
  connection: QuiboComputerConnection,
  engineOnline: boolean,
  healthChecking: boolean
): ComputerEngineState {
  if (connection === 'offline') {
    return 'unreachable'
  }
  if (connection !== 'connected') {
    return connection === 'connecting' ? 'checking' : 'reconnecting'
  }
  if (engineOnline) {
    return 'online'
  }
  return healthChecking ? 'checking' : 'offline'
}

export function computerEngineLabel(state: ComputerEngineState, t: Translate): string {
  switch (state) {
    case 'online':
      return t('quibo.shell.engine.online', 'Engine online')
    case 'checking':
      return t('quibo.shell.engine.checking', 'Checking…')
    case 'reconnecting':
      return t('quibo.shell.computers.reconnecting', 'Reconnecting…')
    case 'unreachable':
      return t('quibo.shell.computers.offline', 'Offline')
    case 'offline':
      return t('quibo.shell.engine.offline', 'Engine offline')
  }
}

export function computerConnectionLabel(connection: QuiboComputerConnection, t: Translate): string {
  switch (connection) {
    case 'connected':
      return t('quibo.shell.computers.connected', 'Connected')
    case 'connecting':
      return t('quibo.shell.computers.connecting', 'Connecting…')
    case 'reconnecting':
      return t('quibo.shell.computers.reconnecting', 'Reconnecting…')
    case 'offline':
      return t('quibo.shell.computers.offline', 'Offline')
  }
}

export function computerSubtitle(
  connection: QuiboComputerConnection,
  transport: QuiboComputerTransport,
  t: Translate
): string {
  const via = TRANSPORT_LABEL[transport]
  if (connection === 'connected') {
    return `connected via ${via}`
  }
  if (connection === 'connecting') {
    return `connecting via ${via}…`
  }
  if (connection === 'reconnecting') {
    return t('quibo.shell.computers.reconnectingVia', 'reconnecting via {{transport}}…', {
      transport: via
    })
  }
  return `offline · ${via}`
}
