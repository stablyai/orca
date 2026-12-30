import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  authorityKey,
  type HostAuthority
} from '../../../../../shared/execution-host/host-authority'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  getEnvironmentSshStateGeneration,
  getEnvironmentSshTargetConnectionGeneration
} from '@/store/slices/ssh/runtime-environment-ssh'
import { getLocalSshTargetConnectionGeneration } from '@/store/slices/ssh/create-ssh-slice'
import {
  fencedRuntimeConnectionGeneration,
  getRuntimeEnvironmentConnectionGeneration
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  resolveWorktreeOperationRoute,
  type WorktreeOperationRoute
} from './worktree-operation-route'

type OperationRouteState = Parameters<typeof resolveWorktreeOperationRoute>[0]

export type WorktreeOperationGenerationGuard = {
  /** `provenRuntimeId`: the runtime this operation's own call proved; a move to it is held to. */
  assertCurrent: (provenRuntimeId?: string) => WorktreeOperationRoute
}

export type WorktreeOperationGenerationSnapshot = {
  route: WorktreeOperationRoute
  authority?: HostAuthority
  runtimeConnectionGeneration: number | null
  runtimePairingRevision: number | undefined
  runtimeSshGeneration: number | null
  nestedSshGeneration: number | null
  directSshGeneration: number | null
}

export function captureWorktreeOperationGenerationSnapshot(
  expectedRoute: WorktreeOperationRoute,
  authority?: HostAuthority
): WorktreeOperationGenerationSnapshot {
  const environmentId = expectedRoute.runtimeEnvironmentId
  const executionHost = parseExecutionHostId(authority?.at ?? expectedRoute.executionHostId)
  return {
    route: expectedRoute,
    ...(authority ? { authority: { endpoint: { ...authority.endpoint }, at: authority.at } } : {}),
    runtimeConnectionGeneration: environmentId
      ? getRuntimeEnvironmentConnectionGeneration(environmentId)
      : null,
    runtimePairingRevision: environmentId
      ? getRuntimeEnvironmentRevision(environmentId)
      : undefined,
    runtimeSshGeneration: environmentId ? getEnvironmentSshStateGeneration(environmentId) : null,
    nestedSshGeneration:
      environmentId && executionHost?.kind === 'ssh'
        ? getEnvironmentSshTargetConnectionGeneration(environmentId, executionHost.targetId)
        : null,
    directSshGeneration:
      !environmentId && executionHost?.kind === 'ssh'
        ? getLocalSshTargetConnectionGeneration(executionHost.targetId)
        : null
  }
}

export function assertWorktreeOperationGenerationSnapshotCurrent(
  getState: () => OperationRouteState,
  worktreeId: string,
  snapshot: WorktreeOperationGenerationSnapshot,
  createError: () => Error,
  resolveCurrentRoute?: () => WorktreeOperationRoute | null,
  resolveCurrentAuthority?: () => HostAuthority | undefined
): WorktreeOperationRoute {
  const environmentId = snapshot.route.runtimeEnvironmentId
  const executionHost = parseExecutionHostId(
    snapshot.authority?.at ?? snapshot.route.executionHostId
  )
  const currentRoute = resolveCurrentRoute
    ? resolveCurrentRoute()
    : resolveWorktreeOperationRoute(getState(), worktreeId)
  const currentAuthority = snapshot.authority ? resolveCurrentAuthority?.() : undefined
  if (
    JSON.stringify(currentRoute) !== JSON.stringify(snapshot.route) ||
    (snapshot.authority &&
      (!currentAuthority || authorityKey(currentAuthority) !== authorityKey(snapshot.authority))) ||
    (environmentId &&
      getRuntimeEnvironmentConnectionGeneration(environmentId) !==
        snapshot.runtimeConnectionGeneration) ||
    (environmentId &&
      getRuntimeEnvironmentRevision(environmentId) !== snapshot.runtimePairingRevision) ||
    (environmentId &&
      getEnvironmentSshStateGeneration(environmentId) !== snapshot.runtimeSshGeneration) ||
    (environmentId &&
      executionHost?.kind === 'ssh' &&
      getEnvironmentSshTargetConnectionGeneration(environmentId, executionHost.targetId) !==
        snapshot.nestedSshGeneration) ||
    (!environmentId &&
      executionHost?.kind === 'ssh' &&
      getLocalSshTargetConnectionGeneration(executionHost.targetId) !==
        snapshot.directSshGeneration)
  ) {
    throw createError()
  }
  return snapshot.route
}

export type WorktreeOperationMachineContinuity = {
  registered: boolean
  isProven: () => boolean
}

export function captureWorktreeOperationMachineContinuity(
  environmentId: string | null
): WorktreeOperationMachineContinuity | undefined {
  if (!environmentId) {
    return undefined
  }
  const pairingId = pairingEnvironmentId(environmentId)
  if (getRuntimeEnvironmentRegistration(pairingId)) {
    const machine = captureRuntimeEnvironmentMachine(pairingId)
    return { registered: true, isProven: machine.isProven }
  }
  if (
    pairingId === environmentId &&
    sharedBotHostFor({ kind: 'environment', environmentId }) !== null
  ) {
    return {
      registered: false,
      isProven: () =>
        sharedBotHostFor({ kind: 'environment', environmentId }) !== null &&
        getRuntimeEnvironmentRegistration(environmentId) === undefined
    }
  }
  return { registered: false, isProven: () => false }
}

function withUpdatedTransport(
  snapshot: WorktreeOperationGenerationSnapshot,
  environmentId: string,
  runtimeConnectionGeneration: number
): WorktreeOperationGenerationSnapshot {
  const isSsh =
    parseExecutionHostId(snapshot.authority?.at ?? snapshot.route.executionHostId)?.kind === 'ssh'
  return {
    ...snapshot,
    runtimeConnectionGeneration,
    runtimePairingRevision:
      snapshot.runtimePairingRevision === undefined
        ? undefined
        : resolveContinuedRuntimeEnvironmentRevision(
            environmentId,
            snapshot.runtimePairingRevision
          ),
    ...(isSsh ? {} : { runtimeSshGeneration: getEnvironmentSshStateGeneration(environmentId) })
  }
}

export function holdWorktreeOperationGenerationSnapshot(
  snapshot: WorktreeOperationGenerationSnapshot,
  provenRuntimeId: string | undefined,
  machineContinuity?: WorktreeOperationMachineContinuity
): WorktreeOperationGenerationSnapshot {
  const environmentId = snapshot.route.runtimeEnvironmentId
  if (
    !environmentId ||
    provenRuntimeId === undefined ||
    snapshot.runtimeConnectionGeneration === null
  ) {
    return snapshot
  }
  const pairingId = pairingEnvironmentId(environmentId)
  const machineProven = machineContinuity
    ? machineContinuity.isProven()
    : getRuntimeEnvironmentRegistration(pairingId)
      ? captureRuntimeEnvironmentMachine(pairingId).isProven()
      : pairingId === environmentId &&
        sharedBotHostFor({ kind: 'environment', environmentId }) !== null
  if (!machineProven) {
    return snapshot
  }
  const held = fencedRuntimeConnectionGeneration(
    environmentId,
    snapshot.runtimeConnectionGeneration,
    provenRuntimeId
  )
  return held === null ? snapshot : withUpdatedTransport(snapshot, environmentId, held)
}

/** Refreshes only non-SSH transport state for a new save once machine continuity is proven. */
export function refreshWorktreeOperationTransportSnapshot(
  snapshot: WorktreeOperationGenerationSnapshot,
  machineContinuity?: WorktreeOperationMachineContinuity
): WorktreeOperationGenerationSnapshot | null {
  const environmentId = snapshot.route.runtimeEnvironmentId
  if (!environmentId || snapshot.runtimeConnectionGeneration === null) {
    return snapshot
  }
  const isSsh =
    parseExecutionHostId(snapshot.authority?.at ?? snapshot.route.executionHostId)?.kind === 'ssh'
  const currentGen = getRuntimeEnvironmentConnectionGeneration(environmentId)
  const transportChanged =
    currentGen !== snapshot.runtimeConnectionGeneration ||
    getRuntimeEnvironmentRevision(environmentId) !== snapshot.runtimePairingRevision ||
    (!isSsh && getEnvironmentSshStateGeneration(environmentId) !== snapshot.runtimeSshGeneration)
  if (!transportChanged) {
    return machineContinuity?.registered && !machineContinuity.isProven() ? null : snapshot
  }
  return machineContinuity?.isProven()
    ? withUpdatedTransport(snapshot, environmentId, currentGen)
    : null
}

export function captureWorktreeOperationGenerationGuard(
  getState: () => OperationRouteState,
  worktreeId: string,
  expectedRoute: WorktreeOperationRoute,
  createError: () => Error,
  resolveCurrentRoute?: () => WorktreeOperationRoute | null
): WorktreeOperationGenerationGuard {
  let snapshot = captureWorktreeOperationGenerationSnapshot(expectedRoute)
  const machineContinuity = captureWorktreeOperationMachineContinuity(
    expectedRoute.runtimeEnvironmentId
  )

  return {
    assertCurrent: (provenRuntimeId) => {
      if (machineContinuity?.registered && !machineContinuity.isProven()) {
        throw createError()
      }
      const candidate = holdWorktreeOperationGenerationSnapshot(
        snapshot,
        provenRuntimeId,
        machineContinuity
      )
      const route = assertWorktreeOperationGenerationSnapshotCurrent(
        getState,
        worktreeId,
        candidate,
        createError,
        resolveCurrentRoute
      )
      snapshot = candidate
      return route
    }
  }
}
