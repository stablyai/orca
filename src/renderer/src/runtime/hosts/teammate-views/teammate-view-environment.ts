// The environment a viewed teammate's workspace runs on (`teammateViewOwner`): main answers it
// in-process as one more device of theirs. It is no paired host: no catalog, host list, status map
// or poll holds it, so nothing syncs its host's catalog over it. What the paired paths read of it
// is answered here.
import { useSyncExternalStore } from 'react'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { teammateViewKeyOf } from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  runtimeCompatibilityChecks,
  subscribeRuntimeCompatibilityStatus
} from '../../rpc/compatibility/runtime-compatibility-cache'
import {
  sharedBotHostFor,
  subscribeSharedBotHosts
} from '../shared-bot-hosts/shared-bot-host-catalog'

/** The registration to pin for a request. Main authorizes a view per call without a catalog row. */
export function runtimeEnvironmentPairingId(environmentId: string): string | null {
  return teammateViewKeyOf(environmentId) ? null : pairingEnvironmentId(environmentId)
}

/** Whether calls on `target` run as a teammate's device: a shared agent's host, or the owner's view
 *  of a teammate's workspace, which is one more of their devices. */
export function answersAsTeammateDevice(target: RuntimeClientTarget): boolean {
  return (
    sharedBotHostFor(target) !== null ||
    (target.kind === 'environment' && teammateViewKeyOf(target.environmentId) !== null)
  )
}

/** `answersAsTeammateDevice`, followed as shares arrive or end. */
export function useAnswersAsTeammateDevice(environmentId: string): boolean {
  return useSyncExternalStore(subscribeSharedBotHosts, () =>
    answersAsTeammateDevice({ kind: 'environment', environmentId })
  )
}

/** Wakes when a view environment's probed status changes; no-op for any other environment. */
export function subscribeTeammateViewStatus(
  environmentId: string,
  listener: () => void
): () => void {
  if (!teammateViewKeyOf(environmentId)) {
    return () => {}
  }
  return subscribeRuntimeCompatibilityStatus((changedId) => {
    if (changedId === environmentId || changedId === '') {
      listener()
    }
  })
}

/** The view's status as its device's `status.get` answered it, once probed; null for any other host. */
export function teammateViewStatus(environmentId: string): RuntimeStatus | null {
  return teammateViewKeyOf(environmentId)
    ? (runtimeCompatibilityChecks.get(environmentId)?.status ?? null)
    : null
}

const entries = new WeakMap<RuntimeStatus, RuntimeEnvironmentStatus>()

/** The view's status as a host status entry reads it, for surfaces that show a host's state: it is
 *  answered in-process, so reached once probed. Kept per status, so readers see one object. */
export function teammateViewStatusEntry(
  environmentId: string
): RuntimeEnvironmentStatus | undefined {
  const status = teammateViewStatus(environmentId)
  if (!status) {
    return undefined
  }
  let entry = entries.get(status)
  if (!entry) {
    entry = { status, checkedAt: 0 }
    entries.set(status, entry)
  }
  return entry
}
