import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { settingsRead } from '../../settings/mobile-settings-read-operations'
import { settingsField } from '../../settings/mobile-settings-projection'
import {
  rpcClientForExecutionHost,
  scopeRpcClientToExecutionHost
} from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { translate } from '../../i18n/mobile-i18n'

/** Where tracker account setup (Linear, Jira) stores the account: the desktop's tracker host, or a
 *  desktop older than per-host tracker accounts that stores it itself. Unconfirmed when unreadable. */
export type TrackerAccountDestination =
  | { kind: 'host'; host: ExecutionHostId }
  | { kind: 'legacy' }
  | { kind: 'unconfirmed' }

export async function readTrackerAccountDestination(
  client: RpcClient
): Promise<TrackerAccountDestination> {
  const settings = await settingsRead
    .request(client)
    .then((reply) => settingsRead.interpret(reply))
    .catch(() => null)
  if (!settings?.accepted) {
    return { kind: 'unconfirmed' }
  }
  const raw = settingsField(settings.value, 'trackerAccountHost')
  if (raw === undefined) {
    return { kind: 'legacy' }
  }
  const host = normalizeExecutionHostId(typeof raw === 'string' ? raw : null)
  return host ? { kind: 'host', host } : { kind: 'unconfirmed' }
}

/** Taken as setup opens, so a later change of the desktop's default cannot move the account. */
export type TrackerAccountBinding = { destination: Promise<TrackerAccountDestination> }

export function bindTrackerAccount(client: RpcClient): TrackerAccountBinding {
  return { destination: readTrackerAccountDestination(client) }
}

export class TrackerAccountDestinationError extends Error {
  constructor() {
    super(
      translate(
        'tasks.trackerAccount.destinationUnconfirmed',
        "Couldn't confirm which computer saves this account. Reconnect, then try again."
      )
    )
  }
}

function clientOnHost(
  client: RpcClient,
  hostCapabilities: readonly string[],
  host: ExecutionHostId
): RpcClient | null {
  // Tag this computer too: an untagged call would follow the desktop's current default.
  return host === LOCAL_EXECUTION_HOST_ID
    ? scopeRpcClientToExecutionHost(client, host)
    : rpcClientForExecutionHost(client, hostCapabilities, host)
}

/** Account reads follow the bound host when it is known; otherwise the desktop answers, as before. */
export async function trackerAccountReadClient(
  binding: TrackerAccountBinding | null,
  client: RpcClient,
  hostCapabilities: readonly string[]
): Promise<RpcClient> {
  const destination = await binding?.destination
  return destination?.kind === 'host'
    ? (clientOnHost(client, hostCapabilities, destination.host) ?? client)
    : client
}

/** The client an account write (a token, a workspace choice) goes through. It refuses unless the
 *  destination bound at setup is confirmed and still the desktop's tracker host right now. */
export async function trackerAccountWriteClient(
  binding: TrackerAccountBinding | null,
  client: RpcClient,
  hostCapabilities: readonly string[]
): Promise<RpcClient> {
  const bound = await binding?.destination
  if (!bound || bound.kind === 'unconfirmed') {
    throw new TrackerAccountDestinationError()
  }
  const current = await readTrackerAccountDestination(client)
  if (!sameDestination(bound, current)) {
    throw new TrackerAccountDestinationError()
  }
  if (bound.kind === 'legacy') {
    return client
  }
  const target = clientOnHost(client, hostCapabilities, bound.host)
  if (!target) {
    throw new TrackerAccountDestinationError()
  }
  return target
}

function sameDestination(a: TrackerAccountDestination, b: TrackerAccountDestination): boolean {
  if (a.kind === 'host' && b.kind === 'host') {
    return a.host === b.host
  }
  return a.kind === 'legacy' && b.kind === 'legacy'
}
