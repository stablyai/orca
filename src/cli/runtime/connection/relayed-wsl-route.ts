// A paired machine's own WSL host, reached as the
// desktop reaches it (runtime.client-relay.v1) — each call goes to that machine naming the host in
// `executionHost`. An older machine ignores `executionHost` and would run the call on itself, so
// every call first reads the machine's own status on the same socket and goes out only if it relays.
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { isPlainRecord } from '#shared/validation/plain-record'
import { RuntimeClientError } from './types'

/** The paired machine's own status (no `executionHost`) must vouch that it relays this socket. */
export function assertMachineRelays(
  status: RuntimeRpcResponse<RuntimeStatus>,
  machineName: string
): void {
  if (!status.ok) {
    return
  }
  if (!status.result.capabilities?.includes(RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'remote_runtime_unavailable',
      `${machineName} needs an Orca update to open its WSL hosts from here. Nothing was sent.`,
      {
        reason: MACHINE_DOES_NOT_RELAY,
        nextSteps: [`Update Orca on ${machineName}, then try again.`]
      }
    )
  }
}

const MACHINE_DOES_NOT_RELAY = 'machine_does_not_relay'

/** The paired machine answered, but without the relay: it has no WSL hosts to offer this client. */
export function isMachineWithoutRelay(error: unknown): boolean {
  if (!(error instanceof RuntimeClientError)) {
    return false
  }
  const data: unknown = error.data
  return (
    typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    data.reason === MACHINE_DOES_NOT_RELAY
  )
}

/** The machine refuses a host it can't reach (a stopped distro) in words for its own phone ("on
 *  your computer"); here that computer is the machine, so the refusal names it and how to start it. */
export function relayedRefusalForCli<TResult>(
  response: RuntimeRpcResponse<TResult>,
  machine: { name: string; runtimeId: string | null }
): RuntimeRpcResponse<TResult> {
  if (response.ok || response.error.code !== 'remote_runtime_unavailable') {
    return response
  }
  // A refusal with its own reason already says what to do.
  if (isPlainRecord(response.error.data) && 'reason' in response.error.data) {
    return response
  }
  const replied = response._meta?.runtimeId
  if (replied && machine.runtimeId && replied !== machine.runtimeId) {
    // The WSL host answered itself; its words are already about itself.
    return response
  }
  const message = `${machine.name} can’t reach this WSL host right now. If it’s stopped, start it in Orca on ${machine.name}, then try again.`
  return { ...response, error: { ...response.error, message } }
}
