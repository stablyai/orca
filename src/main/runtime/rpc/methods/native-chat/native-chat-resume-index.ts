import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptAgent } from '../../../../../shared/native-chat/native-chat-agent-support'
import type { NativeChatResumePoint } from '../../../../../shared/rpc-contract/native-chat/native-chat-params'

/** Where the first page starts for a client holding `resumeAfter`; its offset and timestamp catch a rewritten file. */
export function resumeIndex(
  messages: readonly NativeChatMessage[],
  resumeAfter: NativeChatResumePoint | undefined,
  agent: NativeChatTranscriptAgent | null
): number {
  // OpenCode rows can change after they are written, so holding the newest says nothing about the rest.
  if (!resumeAfter || agent === 'opencode') {
    return -1
  }
  return messages.findLastIndex(
    (message) =>
      message.id === resumeAfter.id &&
      message.transcriptOrder === resumeAfter.transcriptOrder &&
      (message.timestamp ?? null) === resumeAfter.timestamp
  )
}
