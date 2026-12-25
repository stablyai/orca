import type { FederatedWorkerStartRequest } from './federated-worker-start-request'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'

export function federatedStartProtocol(
  status: RuntimeStatus,
  supportsControlMail: boolean
): number {
  return supportsControlMail &&
    status.capabilities?.includes(ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY)
    ? ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
    : supportsControlMail
      ? ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION
      : 1
}

export function federatedWorkerWorkspaceFields(
  params: FederatedWorkerStartRequest['params'],
  createsWorktree: boolean,
  creationSetupSource: string
) {
  return {
    name: params.name,
    repo: params.repo,
    baseBranch: params.baseBranch,
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    setup: createsWorktree ? params.setup : undefined,
    setupSource: createsWorktree ? creationSetupSource : undefined,
    terminal: params.terminal,
    agent: params.agent
  }
}
