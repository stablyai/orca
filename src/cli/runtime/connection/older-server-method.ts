import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import type { RuntimeRpcFailure } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { readOrcaCliVersion } from '../../cli-version'
import { RuntimeRpcFailureError } from './types'

type StatusVerifier = {
  noteVerifiedStatus: (status: RuntimeStatus) => void
}

// The version each client last verified through its compat gate, so a failed call never
// needs a request of its own to find out how old the server is.
const verifiedServerVersions = new WeakMap<object, string>()
const trackedGates = new WeakSet<StatusVerifier>()

/**
 * A paired server stays on the version it was installed with while the CLI updates, so a
 * command added since then fails with a raw `Unknown method: …`. When both versions prove the
 * server is older, say so and name the fix; a newer or equal server keeps the raw error.
 */
export function olderServerMethodNotFoundMessage(args: {
  method: string
  serverVersion?: string | null
  clientVersion?: string | null
}): string | null {
  const serverVersion = args.serverVersion?.trim()
  const clientVersion = args.clientVersion?.trim()
  if (
    !serverVersion ||
    !clientVersion ||
    !isValidAppVersion(serverVersion) ||
    !isValidAppVersion(clientVersion)
  ) {
    return null
  }
  if (compareAppVersions(serverVersion, clientVersion) >= 0) {
    return null
  }
  return `The paired Orca server runs ${serverVersion}, older than this CLI (${clientVersion}), and does not support \`${args.method}\`. Update Orca on that server and run the command again.`
}

/**
 * Remembers the server version every time the compat gate verifies a status for this client.
 * The gate keeps its own behavior; only the observed appVersion is recorded.
 */
export function trackServerVersion(client: object, gate: StatusVerifier): void {
  if (trackedGates.has(gate)) {
    return
  }
  trackedGates.add(gate)
  const verify = gate.noteVerifiedStatus.bind(gate)
  gate.noteVerifiedStatus = (status) => {
    const appVersion = status.appVersion?.trim()
    if (appVersion) {
      verifiedServerVersions.set(client, appVersion)
    } else {
      verifiedServerVersions.delete(client)
    }
    verify(status)
  }
}

/**
 * Turns a remote method_not_found into the older-server explanation when the last status the
 * compat gate verified reports an older version. The error code stays method_not_found and
 * callers that handle that code keep working; without a known version the raw error is kept.
 */
export function olderServerMethodFailure(
  client: object,
  response: RuntimeRpcFailure,
  method: string
): RuntimeRpcFailureError {
  if (response.error.code !== 'method_not_found' || method === 'status.get') {
    return new RuntimeRpcFailureError(response)
  }
  const message = olderServerMethodNotFoundMessage({
    method,
    serverVersion: verifiedServerVersions.get(client),
    clientVersion: readOrcaCliVersion()
  })
  return new RuntimeRpcFailureError(
    message ? { ...response, error: { ...response.error, message } } : response
  )
}
