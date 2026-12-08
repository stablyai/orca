// The runtime each relayed WSL host last answered status.get with, through its paired machine.
// A window that read that status may expect the same runtime; any other expectation is refused.
import {
  toRelayedWslHostEnvironmentId,
  type RelayedWslHostTarget
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const runtimeIds = new Map<string, string>()

/** Records the runtime a relayed host's status answer names. */
export function noteRelayedWslHostAnswer(
  target: RelayedWslHostTarget,
  method: string,
  response: RuntimeRpcResponse<unknown>
): void {
  if (method !== 'status.get' || !response.ok) {
    return
  }
  const result: unknown = response.result
  const runtimeId =
    typeof result === 'object' && result !== null && 'runtimeId' in result
      ? result.runtimeId
      : undefined
  if (typeof runtimeId === 'string' && runtimeId) {
    runtimeIds.set(toRelayedWslHostEnvironmentId(target), runtimeId)
  }
}

/** Whether a window's runtime expectation names the runtime this host last answered with. */
export function relayedWslHostRuntimeMatches(
  target: RelayedWslHostTarget,
  expectedRuntimeId: string
): boolean {
  return runtimeIds.get(toRelayedWslHostEnvironmentId(target)) === expectedRuntimeId
}

export function clearRelayedWslHostRuntimeIdsForTests(): void {
  runtimeIds.clear()
}
