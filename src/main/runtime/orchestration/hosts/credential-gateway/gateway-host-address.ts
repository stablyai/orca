import { resolveEnvironment } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getPreferredPairedRuntimeConnection } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { getStoredHost } from '../../db/hosts/host-registry-store'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { credentialGatewayEnv } from '../../../../credential-gateway/credential-gateway-env'

// 100.64.0.0/10: tailnet addresses.
function isTailnet(host: string): boolean {
  const parts = host.split('.').map(Number)
  return parts.length === 4 && parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127
}

function hostOf(address: string): string {
  try {
    return new URL(address.includes('://') ? address : `ws://${address}`).hostname
  } catch {
    return ''
  }
}

/** The owner's `gateway` label as a URL, or null when it is not an http(s) address. */
function gatewayLabelUrl(label: string): string | null {
  try {
    const url = new URL(label)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname
      ? url.toString().replace(/\/$/, '')
      : null
  } catch {
    return null
  }
}

/** The addresses the coordinator's credential gateway listens on (ORCA_CREDENTIAL_GATEWAY_LISTEN,
 *  comma-separated). */
function gatewayListenAddresses(): string[] {
  return (credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_LISTEN') ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean)
}

/**
 * The credential gateway address a host reaches: the owner's `gateway` label on the host when set, else the
 * listen address on the same network as the host's pairing address (tailnet or not), else the
 * first. https once the credential gateway serves TLS. Null when the credential gateway is not configured or the host is not
 * paired under this pairing.
 */
export async function gatewayUrlFor(
  db: OrchestrationDb,
  environmentId: string,
  peerFingerprint: string,
  currentFingerprint: string
): Promise<string | null> {
  if (peerFingerprint !== currentFingerprint) {
    return null
  }
  // A host labelled before the rename to credential gateway carries `relay=` instead.
  const labels = getStoredHost(db, environmentId)?.labels
  const label = labels?.gateway ?? labels?.relay
  if (label) {
    return gatewayLabelUrl(label)
  }
  const listen = gatewayListenAddresses()
  if (listen.length === 0) {
    return null
  }
  const environment = await resolveEnvironment(
    getAppEnvironment().getPath('userData'),
    environmentId
  ).catch(() => null)
  const endpoint = environment ? getPreferredPairedRuntimeConnection(environment).endpoint : ''
  const tailnet = isTailnet(hostOf(endpoint))
  const chosen = listen.find((address) => isTailnet(hostOf(address)) === tailnet) ?? listen[0]!
  const scheme = credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_TLS_CERT') ? 'https' : 'http'
  return `${scheme}://${chosen}`
}
