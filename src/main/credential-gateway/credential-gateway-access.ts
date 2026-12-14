import type { IncomingMessage, ServerResponse } from 'node:http'
import { TLSSocket } from 'node:tls'
import { parseGitCall } from './credential-gateway-git'
import {
  presentedGatewayToken,
  type CredentialGatewayLaunch,
  type CredentialGatewayLaunchTokens
} from './credential-gateway-launch-tokens'

const HOST_SAN = /(?:^|,\s*)URI:orca-host:([A-Za-z0-9._:-]{1,256})(?:,|$)/

export type GatewayAccessDeps = {
  tokens: CredentialGatewayLaunchTokens
  peerForCertificate: (environmentId: string, fingerprint: string) => Promise<string | null>
  launchAllowed: (launch: CredentialGatewayLaunch) => boolean
}

/** Resolve the authorized TLS leaf to the current pairing under which it was issued. */
export async function certifiedHost(
  deps: GatewayAccessDeps,
  req: IncomingMessage
): Promise<{ environmentId: string; peerFingerprint: string } | null> {
  if (!(req.socket instanceof TLSSocket) || !req.socket.authorized) {
    return null
  }
  const cert = req.socket.getPeerCertificate()
  const environmentId = HOST_SAN.exec(cert.subjectaltname ?? '')?.[1]
  if (!environmentId || !cert.fingerprint256 || !(Date.parse(cert.valid_to) > Date.now())) {
    return null
  }
  const peerFingerprint = await deps.peerForCertificate(environmentId, cert.fingerprint256)
  return peerFingerprint ? { environmentId, peerFingerprint } : null
}

/** The launch a request may act for: a live token, presented from its own host, still allowed. */
export async function authorizedLaunch(
  deps: GatewayAccessDeps,
  req: IncomingMessage
): Promise<{ token: string; launch: CredentialGatewayLaunch } | null> {
  const token = presentedGatewayToken(req.headers)
  const host = token ? await certifiedHost(deps, req) : null
  const launch = host ? deps.tokens.resolve(token) : null
  if (
    !launch ||
    !token ||
    !host ||
    host.environmentId !== launch.environmentId ||
    host.peerFingerprint !== launch.peerFingerprint ||
    !deps.launchAllowed(launch)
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

/**
 * A host's own Orca fetching for the work placed on it (no launch token yet): only with mutual TLS,
 * only git fetches, and only the repositories of that work, as a launch that can push nothing.
 */
export async function hostRuntimeRead(
  deps: GatewayAccessDeps & {
    hostGitReadScope?: (environmentId: string) => Promise<readonly string[]>
  },
  req: IncomingMessage
): Promise<{ launch: CredentialGatewayLaunch } | null> {
  const host = await certifiedHost(deps, req)
  const path = req.url ?? ''
  if (
    !host ||
    !deps.hostGitReadScope ||
    presentedGatewayToken(req.headers) ||
    !path.startsWith('/git/') ||
    parseGitCall(req.method ?? 'GET', path)?.service !== 'git-upload-pack'
  ) {
    return null
  }
  const read = await deps.hostGitReadScope(host.environmentId)
  if (read.length === 0) {
    return null
  }
  return {
    launch: {
      agent: 'job',
      accountId: null,
      environmentId: host.environmentId,
      dispatchId: null,
      taskId: null,
      grantId: null,
      peerFingerprint: host.peerFingerprint,
      branch: null,
      git: { read, push: null, protectedBranches: [] },
      source: null,
      mayUseAccounts: [],
      issuedAt: Date.now()
    }
  }
}
