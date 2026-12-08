import type { IncomingMessage, ServerResponse } from 'node:http'
import { TLSSocket } from 'node:tls'
import {
  presentedGatewayToken,
  type CredentialGatewayLaunch,
  type CredentialGatewayLaunchTokens
} from './credential-gateway-launch-tokens'

const HOST_SAN = /(?:^|,\s*)URI:orca-host:([A-Za-z0-9._:-]{1,256})(?:,|$)/

/** The paired host a client certificate names; null without one (plain HTTP, or none presented). */
export function certifiedHostId(req: IncomingMessage): string | null {
  if (!(req.socket instanceof TLSSocket) || !req.socket.authorized) {
    return null
  }
  const san = req.socket.getPeerCertificate().subjectaltname ?? ''
  return HOST_SAN.exec(san)?.[1] ?? null
}

export type GatewayAccessDeps = {
  tokens: CredentialGatewayLaunchTokens
  /** Mutual TLS is on: the certificate, not the address, names the host. */
  tls?: unknown
  launchAllowed?: (launch: CredentialGatewayLaunch) => boolean
}

/** With mutual TLS the certificate names the host; on the tailnet without it, the first address
 *  the token was presented from stands in for it. */
function presentedFromItsHost(
  deps: GatewayAccessDeps,
  req: IncomingMessage,
  token: string,
  launch: CredentialGatewayLaunch
): boolean {
  if (deps.tls) {
    const host = certifiedHostId(req)
    return host !== null && host === launch.environmentId
  }
  return deps.tokens.bindSource(token, (req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''))
}

/** The launch a request may act for: a live token, presented from its own host, still allowed. */
export function authorizedLaunch(
  deps: GatewayAccessDeps,
  req: IncomingMessage
): { token: string; launch: CredentialGatewayLaunch } | null {
  const token = presentedGatewayToken(req.headers)
  const launch = deps.tokens.resolve(token)
  if (
    !launch ||
    !token ||
    deps.launchAllowed?.(launch) === false ||
    !presentedFromItsHost(deps, req, token, launch)
  ) {
    return null
  }
  return { token, launch }
}

export function refuse(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ type: 'error', error: { type: 'gateway_error', message } }))
}
