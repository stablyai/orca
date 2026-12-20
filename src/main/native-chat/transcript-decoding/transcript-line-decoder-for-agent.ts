import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../../shared/native-chat/native-chat-agent-support'
import { decodeClaudeChatTranscriptLine } from './transcript-line-decoders-claude'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import { decodeCopilotTranscriptLine } from './transcript-line-decoders-copilot'
import { decodeGrokTranscriptLine } from './transcript-line-decoders-grok'
import { decodeOmpChatTranscriptLine } from './transcript-line-decoders-omp'

export type NativeChatLineDecoder = (
  line: string,
  fallbackId: string,
  onReasoning?: (message: NativeChatMessage) => void
) => NativeChatMessage | null

const decodeCodexLine: NativeChatLineDecoder = (line, id) => decodeCodexTranscriptLine(line, id)

// Keep worker-transcript-capability's agent set in step with these decoders.
export function nativeChatLineDecoderForAgent(agent: AgentType): NativeChatLineDecoder | null {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  if (transcriptAgent === 'claude') {
    return decodeClaudeChatTranscriptLine
  }
  if (transcriptAgent === 'codex') {
    return decodeCodexLine
  }
  if (transcriptAgent === 'copilot') {
    return decodeCopilotTranscriptLine
  }
  if (transcriptAgent === 'grok') {
    return decodeGrokTranscriptLine
  }
  if (transcriptAgent === 'omp') {
    return decodeOmpChatTranscriptLine
  }
  return null
}
