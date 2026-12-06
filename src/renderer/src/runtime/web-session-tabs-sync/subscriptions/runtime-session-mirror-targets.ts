import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  isDisconnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/hosts/connections/runtime-host-connection-state'
import { getRuntimeSessionMirrorEnvironmentIds } from '../../../lib/workspace/ownership/runtime-session-mirror-owners'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorktreeRuntimeOwnerState } from '../../../lib/workspace/ownership/worktree-runtime-owner-state'
import { listedRuntimeEnvironmentRevision } from '../../rpc/environment-revisions/runtime-environment-revision'

type RuntimeMirrorStatus = {
  status: RuntimeStatus | null
  remoteControl?: RuntimeStatus['remoteControl'] | null
  snapshot?: RuntimeHostStatusSnapshot
  connectionGeneration?: number
  hostContactEpoch?: number
}

type RuntimeMirrorEnvironment = {
  id: string
  createdAt: number
  pairingRevision?: number
}

export type RuntimeSessionMirrorTarget = {
  environmentId: string
  runtimeId: string
  connectionGeneration: number
  pairingRevision: number
  hostContactEpoch: number
}

export type RuntimeSessionMirrorTargetState = Omit<
  WorktreeRuntimeOwnerState,
  'runtimeEnvironments'
> & {
  runtimeEnvironments?: readonly RuntimeMirrorEnvironment[]
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeMirrorStatus>
  /** Shared agents' hosts, which no paired-server row lists; absent, the share list is read. */
  sharedHostEnvironmentIds?: ReadonlySet<string>
  /** Host-wide readers can observe a paired host before this window has any of its workspaces. */
  additionalEnvironmentIds?: Iterable<string>
}

export function getReachableRuntimeSessionMirrorTargets(
  state: RuntimeSessionMirrorTargetState
): RuntimeSessionMirrorTarget[] {
  const environmentById = new Map(
    (state.runtimeEnvironments ?? []).map((environment) => [environment.id, environment])
  )
  const targets: RuntimeSessionMirrorTarget[] = []
  const environmentIds = new Set([
    ...getRuntimeSessionMirrorEnvironmentIds(state),
    ...(state.additionalEnvironmentIds ?? [])
  ])
  for (const environmentId of environmentIds) {
    const entry = state.runtimeStatusByEnvironmentId?.get(environmentId)
    // Use the shared exit verdict: ready transports can have unverifiable probes with null status while flows still deliver. Only confirmed exit permits destructive mirror teardown; checking/reconnecting do not (ssh-execution-boundary.md).
    if (isDisconnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))) {
      continue
    }
    const runtimeId = lastVerifiedRuntimeStatus(entry)?.runtimeId
    if (!runtimeId) {
      continue
    }
    const shared = state.sharedHostEnvironmentIds
    const pairingRevision = listedRuntimeEnvironmentRevision(
      environmentById.get(environmentId),
      environmentId,
      shared && ((id) => shared.has(id))
    )
    if (pairingRevision === undefined) {
      continue
    }
    targets.push({
      environmentId,
      runtimeId,
      connectionGeneration: entry?.connectionGeneration ?? 0,
      pairingRevision,
      hostContactEpoch: entry?.hostContactEpoch ?? 0
    })
  }
  return targets
}
