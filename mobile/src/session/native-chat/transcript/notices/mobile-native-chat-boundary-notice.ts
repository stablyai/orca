import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatNoticeBlock,
  nativeChatNoticeLook
} from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../../../../src/shared/agent-session/failures/agent-session-failure'

const SESSION_CONTINUATION_KINDS = [
  'sessionNotRestored',
  'sessionRestoredWithHistory',
  'sessionBackendChanged',
  'sessionReplacedForMcpServers'
] as const satisfies readonly AgentSessionFailureKind[]

export type MobileNativeChatSessionContinuation = (typeof SESSION_CONTINUATION_KINDS)[number]

/** A chat that carried on in a new agent session: nothing to fix, so it reads as a boundary. */
export function mobileNativeChatSessionContinuation(
  kind: AgentSessionFailureKind | undefined
): MobileNativeChatSessionContinuation | null {
  return SESSION_CONTINUATION_KINDS.find((candidate) => candidate === kind) ?? null
}

const BOUNDARY_LOOKS: ReadonlySet<string> = new Set([
  'divider',
  'compaction',
  'harness-switched',
  'automatic-switch',
  'forked-from'
])

/** Whether a system row's notice draws as a divider, which the list spaces as a boundary. */
export function mobileNativeChatNoticeDrawsBoundary(
  blocks: readonly NativeChatBlock[],
  messageId: string
): boolean {
  const notice = nativeChatNoticeBlock(blocks)
  if (!notice || notice.automationResult) {
    return false
  }
  const kind = nativeChatNoticeLook(notice, messageId).kind
  if (kind === 'line') {
    return (
      mobileNativeChatSessionContinuation(
        readWholeAgentSessionFailureFact(notice.failure)?.kind
      ) !== null
    )
  }
  return BOUNDARY_LOOKS.has(kind)
}
