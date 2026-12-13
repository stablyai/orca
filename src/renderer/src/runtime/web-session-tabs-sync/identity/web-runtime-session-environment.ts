import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import type { WebSessionIntentOwner } from './web-session-intent-owner'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { hasRecentUserGestureFor } from '../../rpc/calls/runtime-rpc-background-read'

export function isWebRuntimeSessionActive(
  activeRuntimeEnvironmentId: string | null | undefined
): boolean {
  // Why: headless serve sessions are owned by the remote runtime, whether the client is web or desktop Electron.
  return Boolean(activeRuntimeEnvironmentId?.trim())
}

export function captureRuntimeEnvironmentCall(
  environmentId: string,
  expectedEnvironmentPairingRevision = getRuntimeEnvironmentRevision(environmentId)
): (args: {
  method: string
  params?: unknown
  timeoutMs?: number
}) => Promise<RuntimeRpcResponse<unknown>> {
  // Its callers mix a person's acts (a tab move, a reopen, a terminal) with automatic reads, so it
  // decides as every other window call does: a click or key on this host just now is a person's.
  // Only a relayed WSL host needs it said: its machine refuses an unmarked call while it sleeps.
  const relayed = parseRelayedWslHostEnvironmentId(environmentId) !== null
  const personAtCapture = relayed && hasRecentUserGestureFor(environmentId)
  return (args) =>
    window.api.runtimeEnvironments.call({
      selector: environmentId,
      ...args,
      expectedEnvironmentPairingRevision,
      ...(personAtCapture || (relayed && hasRecentUserGestureFor(environmentId))
        ? { wake: true }
        : {})
    })
}

export function captureWebSessionIntentOwner(environmentId: string): WebSessionIntentOwner {
  return {
    environmentId,
    pairingRevision: getRuntimeEnvironmentRevision(environmentId)
  }
}

export function matchesWebSessionIntentOwner(owner: WebSessionIntentOwner): boolean {
  return getRuntimeEnvironmentRevision(owner.environmentId) === owner.pairingRevision
}
