import { ANTIGRAVITY_VERIFICATION_REQUIRED } from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-account-verification'
import { nativeChatBotCardOf } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type { NativeChatBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatNoticeLook } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice-block'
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

/** Whether a system row's notice draws as one line, with nothing on it to press. */
export function mobileNativeChatNoticeDrawsLine(
  blocks: readonly NativeChatBlock[],
  messageId: string
): boolean {
  const notice = nativeChatNoticeBlock(blocks)
  if (!notice || nativeChatBotCardOf(notice)) {
    return false
  }
  if (notice.automationResult) {
    return true
  }
  // These have a fix to press: Sign in, Continue, Switch account, Verify.
  const card =
    readWholeAgentSessionFailureFact(notice.failure)?.kind === 'notSignedIn' ||
    notice.usageLimitTurnItemId !== undefined ||
    notice.orcaStop !== undefined ||
    notice.text === ANTIGRAVITY_VERIFICATION_REQUIRED
  return !card && nativeChatNoticeLook(notice, messageId).kind === 'line'
}
