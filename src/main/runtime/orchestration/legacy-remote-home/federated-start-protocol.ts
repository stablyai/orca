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
