import { useMemo, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isRelayedWslMachineUnverified,
  relayedWslHostOf,
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { recomputeOn } from '@/lib/recompute-on'
import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  isRuntimeEnvironmentContinuationPending,
  onRuntimeEnvironmentRevisionsPublished,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentContinuityStamp
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

export type ComposerHostPairing = {
  revision?: number
  /** A reinstalled WSL distro can keep the same name and paired Windows machine. */
  installationId?: string
}

function hostEnvironmentId(hostId: string | null | undefined) {
  const host = parseRoutableExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

/** A draft may follow a proven rotation, but never a different machine under the same id. */
export function readComposerHostPairing(
  hostId: string | null | undefined,
  expected?: ComposerHostPairing
) {
  const environmentId = hostEnvironmentId(hostId)
  const id = environmentId && pairingEnvironmentId(environmentId)
  const revision = id ? getRuntimeEnvironmentRevision(id) : undefined
  const awaitingProof = Boolean(
    id && getRuntimeEnvironmentRegistration(id) && !captureRuntimeEnvironmentMachine(id).isProven()
  )
  const installationId = relayedWslHostOf(hostId)?.installationId
  // A reconnect can leave the previous installation listed until the machine answers again.
  const awaitingList = !!id && id !== environmentId && isRelayedWslMachineUnverified(id)
  const continued = id
    ? resolveContinuedRuntimeEnvironmentRevision(id, expected?.revision)
    : undefined
  const sameParent =
    expected?.revision === undefined || (revision !== undefined && revision === continued)
  const sameDistro =
    expected?.installationId === undefined || installationId === expected.installationId
  const waitingForParent =
    !sameParent &&
    !!id &&
    (revision === undefined || isRuntimeEnvironmentContinuationPending(id, continued))
  return {
    revision,
    installationId,
    matches: sameParent && !awaitingProof && !awaitingList && sameDistro,
    pending:
      awaitingProof ||
      waitingForParent ||
      (sameParent && (awaitingList || (!sameDistro && installationId === undefined)))
  }
}

export function useComposerHostPairing(
  hostId: string | null | undefined,
  expected?: ComposerHostPairing
) {
  const environmentId = hostEnvironmentId(hostId)
  const id = environmentId && pairingEnvironmentId(environmentId)
  const continuity = useSyncExternalStore(
    id ? onRuntimeEnvironmentRevisionsPublished : subscribeToNothing,
    () => (id ? runtimeEnvironmentContinuityStamp(id) : null),
    () => null
  )
  const relays = useSyncExternalStore(
    id !== environmentId ? subscribeRelayedWslHosts : subscribeToNothing,
    () => (id !== environmentId ? relayedWslHostsSnapshot() : null),
    () => null
  )
  const { revision, installationId, matches, pending } = recomputeOn([continuity, relays], () =>
    readComposerHostPairing(hostId, expected)
  )
  const observed = useMemo(
    () =>
      revision !== undefined || installationId !== undefined
        ? { revision, installationId }
        : undefined,
    [revision, installationId]
  )
  return {
    observed,
    matches,
    pending,
    updated:
      matches && (revision !== expected?.revision || installationId !== expected?.installationId)
  }
}
