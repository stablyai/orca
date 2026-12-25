// The runtime each relayed WSL host last answered with, through its paired machine. A window that
// read that host's status may expect the same runtime; any other expectation is refused.
import {
  isRelayedThroughAny,
  toRelayedWslHostEnvironmentId,
  type RelayedWslHostTarget
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

const runtimeIds = new Map<string, string>()

/** Records the runtime a relayed host's reply names: each reply's `_meta`, or a status answer's own.
 *  A reply naming the paired machine's runtime was answered there (a hosted browser page), not
 *  by the WSL host, so it never stands for the host's runtime. */
export function noteRelayedWslHostAnswer(
  target: RelayedWslHostTarget,
  pairedRuntimeId: string | null | undefined,
  method: string,
  response: RuntimeRpcResponse<unknown>
): void {
  const runtimeId = response._meta?.runtimeId || statusRuntimeId(method, response)
  if (runtimeId && runtimeId !== pairedRuntimeId) {
    runtimeIds.set(toRelayedWslHostEnvironmentId(target), runtimeId)
  }
}

function statusRuntimeId(method: string, response: RuntimeRpcResponse<unknown>): string | null {
  if (method !== 'status.get' || !response.ok) {
    return null
  }
  const result: unknown = response.result
  return typeof result === 'object' &&
    result !== null &&
    'runtimeId' in result &&
    typeof result.runtimeId === 'string'
    ? result.runtimeId
    : null
}

/** Whether a window's runtime expectation names the runtime this host last answered with. */
export function relayedWslHostRuntimeMatches(
  target: RelayedWslHostTarget,
  expectedRuntimeId: string
): boolean {
  return runtimeIds.get(toRelayedWslHostEnvironmentId(target)) === expectedRuntimeId
}

/** The runtime this host last answered with, if any answer named one. */
export function relayedWslHostRuntimeId(target: RelayedWslHostTarget): string | undefined {
  return runtimeIds.get(toRelayedWslHostEnvironmentId(target))
}

/** A paired machine was removed: the runtimes its hosts answered with go with it. */
export function forgetRelayedWslHostRuntimeIds(pairedEnvironmentId: string): void {
  const machine = new Set([pairedEnvironmentId])
  for (const environmentId of runtimeIds.keys()) {
    if (isRelayedThroughAny(environmentId, machine)) {
      runtimeIds.delete(environmentId)
    }
  }
}

export function clearRelayedWslHostRuntimeIdsForTests(): void {
  runtimeIds.clear()
}
