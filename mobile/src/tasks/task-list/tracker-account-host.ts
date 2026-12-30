import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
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
  | { kind: 'unconfirmed'; unsupportedRoute?: true }

export async function readTrackerAccountDestination(
  client: RpcClient,
  mode: 'shared' | 'fresh' = 'shared'
): Promise<TrackerAccountDestination> {
  // A settings read already in flight may predate the user's change of destination.
  const request =
    mode === 'fresh'
      ? client.sendRequest(settingsRead.operation.method, undefined, { failWhenDisconnected: true })
      : settingsRead.request(client)
  const settings = await request.then((reply) => settingsRead.interpret(reply)).catch(() => null)
  if (
    !settings?.accepted ||
    !settings.value ||
    typeof settings.value !== 'object' ||
    Array.isArray(settings.value)
  ) {
    return { kind: 'unconfirmed' }
  }
  const raw = settingsField(settings.value, 'trackerAccountHost')
  if (!Object.hasOwn(settings.value, 'trackerAccountHost')) {
    return { kind: 'legacy' }
  }
  const host = parseRoutableExecutionHostId(typeof raw === 'string' ? raw : null)
  return host && host.kind !== 'ssh' && host.id === raw
    ? { kind: 'host', host: host.id }
    : { kind: 'unconfirmed', unsupportedRoute: true }
}

export async function isCurrentTrackerTarget(
  client: RpcClient,
  target: RpcClient
): Promise<boolean> {
  const current = await readTrackerAccountDestination(client, 'fresh')
  if (current.kind === 'unconfirmed') {
    throw new TrackerAccountDestinationError()
  }
  if (current.kind === 'legacy') {
    return target === client
  }
  return scopeRpcClientToExecutionHost(client, current.host) === target
}

/** Taken as setup opens, so a later change of the paired host or desktop default cannot move the account. */
export type TrackerAccountBinding = {
  pairedHostId?: string | null
  destination: Promise<TrackerAccountDestination>
  hostCapabilities: readonly string[]
}

export type TrackerAccountWriteContext = {
  pairedHostId?: string | null
  hostCapabilities?: readonly string[]
}

export type TrackerAccountDestinationFailure = 'changed' | 'unconfirmed'

export function bindTrackerAccount(
  client: RpcClient,
  hostCapabilities: readonly string[],
  pairedHostId?: string | null
): TrackerAccountBinding {
  return {
    pairedHostId: pairedHostId ?? null,
    destination: readTrackerAccountDestination(client),
    hostCapabilities
  }
}

export class TrackerAccountDestinationError extends Error {
  readonly reason: TrackerAccountDestinationFailure
  readonly requiresReopen: boolean

  constructor(reason: TrackerAccountDestinationFailure = 'unconfirmed', requiresReopen = false) {
    super(
      reason === 'changed'
        ? translate(
            'tasks.trackerAccount.destinationChanged',
            'The computer saving this account changed. Reopen setup to confirm the new destination.'
          )
        : translate(
            'tasks.trackerAccount.destinationUnconfirmed',
            "Couldn't confirm which computer saves this account. Reconnect, then try again."
          )
    )
    this.reason = reason
    this.requiresReopen = requiresReopen
  }
}

function clientOnHost(
  client: RpcClient,
  hostCapabilities: readonly string[],
  host: ExecutionHostId
): RpcClient | null {
  if (client.carriesRpcEnvelope?.() === false) {
    return null
  }
  // Tag this computer too: an untagged call would follow the desktop's current default.
  return host === LOCAL_EXECUTION_HOST_ID
    ? scopeRpcClientToExecutionHost(client, host)
    : rpcClientForExecutionHost(client, hostCapabilities, host)
}

/** The client an account write (a token, a workspace choice) goes through. It refuses unless the
 *  destination bound at setup is confirmed and still the active paired host's tracker host right now.
 *  It never rebinds to a different destination; callers must explicitly reopen setup to confirm one. */
export async function trackerAccountWriteClient(
  binding: { current: TrackerAccountBinding | null },
  client: RpcClient,
  context?: TrackerAccountWriteContext
): Promise<RpcClient> {
  const currentBinding = binding.current
  if (!currentBinding) {
    throw new TrackerAccountDestinationError('unconfirmed', true)
  }
  if ((currentBinding.pairedHostId ?? null) !== (context?.pairedHostId ?? null)) {
    throw new TrackerAccountDestinationError('changed', true)
  }
  const bound = await currentBinding.destination
  if (binding.current !== currentBinding) {
    throw new TrackerAccountDestinationError('changed', true)
  }
  if (bound.kind === 'unconfirmed') {
    throw new TrackerAccountDestinationError('unconfirmed', true)
  }
  const current = await readTrackerAccountDestination(client, 'fresh')
  if (binding.current !== currentBinding) {
    throw new TrackerAccountDestinationError('changed', true)
  }
  if (current.kind === 'unconfirmed') {
    if (current.unsupportedRoute) {
      throw new TrackerAccountDestinationError('changed', true)
    }
    throw new TrackerAccountDestinationError('unconfirmed', false)
  }
  if (!sameDestination(bound, current)) {
    throw new TrackerAccountDestinationError('changed', true)
  }
  // Legacy desktops predate per-host tracker accounts and store the account themselves.
  if (bound.kind === 'legacy') {
    return client
  }
  const hostCapabilities = context?.hostCapabilities ?? currentBinding.hostCapabilities
  const target = clientOnHost(client, hostCapabilities, bound.host)
  if (!target) {
    throw new TrackerAccountDestinationError('unconfirmed', false)
  }
  return target
}

function sameDestination(a: TrackerAccountDestination, b: TrackerAccountDestination): boolean {
  if (a.kind === 'host' && b.kind === 'host') {
    return a.host === b.host
  }
  return a.kind === 'legacy' && b.kind === 'legacy'
}
