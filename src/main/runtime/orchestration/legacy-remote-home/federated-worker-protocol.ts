import type { RuntimeRequestGuard } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { parseKnowledgeDelegation } from '../../../../shared/knowledge/knowledge-delegation'
import {
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION,
  ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'

export function workerVersion(capabilities: readonly string[] | undefined): 1 | 2 | 3 {
  if (!capabilities?.includes(ORCHESTRATION_FEDERATION_CONTROL_MAIL_RUNTIME_CAPABILITY)) {
    return 1
  }
  return capabilities.includes(ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_RUNTIME_CAPABILITY)
    ? ORCHESTRATION_FEDERATION_LIFECYCLE_SETTLEMENT_PROTOCOL_VERSION
    : ORCHESTRATION_FEDERATION_CONTROL_MAIL_PROTOCOL_VERSION
}

export function knowledgeParams(
  audience: string | null | undefined,
  context?: { text: string; writesEnabled: boolean } | null
) {
  return {
    knowledgeDelegation: parseKnowledgeDelegation(audience) ?? undefined,
    ...(context
      ? { knowledgeContext: context.text, knowledgeWritesEnabled: context.writesEnabled }
      : {})
  }
}

export function knowledgeGuard(
  context: { assertCurrent: () => void; revalidate: () => Promise<void> } | null
): RuntimeRequestGuard {
  return async () => {
    await context?.revalidate()
    return () => context?.assertCurrent()
  }
}
