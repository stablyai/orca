import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { RuntimeConnectionChangedBeforeSendError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../../../web/runtime/client/web-runtime-request-registry'

export type WorktreeRegistrationRemovalProof = {
  readonly target: RuntimeClientTarget
  readonly runtimeId: string
  readonly pairingRevision: number | undefined
  readonly missingWorktreeIds: ReadonlySet<string>
}

export function createWorktreeRegistrationRemovalProof(
  target: RuntimeClientTarget,
  runtimeId: string,
  missingWorktreeIds: Iterable<string>,
  pairingRevision?: number
): WorktreeRegistrationRemovalProof {
  if (!runtimeId || runtimeId.trim() !== runtimeId) {
    throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
  return {
    target: { ...target },
    runtimeId,
    pairingRevision,
    missingWorktreeIds: new Set(missingWorktreeIds)
  }
}

export function registrationRemovalRpcOwner(
  proof: WorktreeRegistrationRemovalProof | undefined,
  target: RuntimeClientTarget,
  worktreeId: string
): {
  expectedEnvironmentRuntimeId: string
  expectedEnvironmentPairingRevision: number | undefined
} {
  if (
    !proof?.runtimeId ||
    !proof.missingWorktreeIds.has(worktreeId) ||
    proof.target.kind !== target.kind ||
    (proof.target.kind === 'environment' &&
      (target.kind !== 'environment' || proof.target.environmentId !== target.environmentId))
  ) {
    throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
  return {
    expectedEnvironmentRuntimeId: proof.runtimeId,
    expectedEnvironmentPairingRevision: proof.pairingRevision
  }
}
