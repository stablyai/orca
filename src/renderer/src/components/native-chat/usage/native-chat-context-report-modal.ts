import { appStoreActions } from '@/store/actions'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentContextUsage } from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'

export type NativeChatContextReportRequest = {
  sessionId: string
  target: RuntimeClientTarget
  agentLabel: string
  /** What the card showed, for an agent that can't answer now. */
  usage: StructuredAgentContextUsage
}

export function openNativeChatContextReport(request: NativeChatContextReportRequest): void {
  appStoreActions.openModal('chat-context-report', { request })
}

export function readNativeChatContextReportRequest(
  data: Record<string, unknown>
): NativeChatContextReportRequest | null {
  const { request } = data
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only openNativeChatContextReport opens this modal.
  return request ? (request as NativeChatContextReportRequest) : null
}
