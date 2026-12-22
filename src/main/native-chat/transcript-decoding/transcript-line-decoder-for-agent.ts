import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../../shared/native-chat/native-chat-agent-support'
import { decodeClaudeChatTranscriptLine } from './transcript-line-decoders-claude'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import { decodeCopilotTranscriptLine } from './transcript-line-decoders-copilot'
import { decodeGrokTranscriptLine } from './transcript-line-decoders-grok'
import { decodeMuseTranscriptLine } from './transcript-line-decoders-muse'
import { decodeOmpChatTranscriptLine } from './transcript-line-decoders-omp'

/** One transcript line normally yields one message; a batching record (Muse retained frame) may yield several, in order. */
export type NativeChatDecodedLine = NativeChatMessage | readonly NativeChatMessage[] | null

export type NativeChatLineDecoder = (line: string, fallbackId: string) => NativeChatDecodedLine

export type NativeChatDecodedLineObserver = (
  line: string,
  fallbackId: string,
  offset: number,
  decoded: NativeChatDecodedLine
) => void

export function nativeChatDecodedMessages(
  decoded: NativeChatDecodedLine
): readonly NativeChatMessage[] {
  if (decoded === null) {
    return []
  }
  return 'role' in decoded ? [decoded] : decoded
}

// Keep worker-transcript-capability's agent set in step with these decoders.
export function nativeChatLineDecoderForAgent(agent: AgentType): NativeChatLineDecoder | null {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  if (transcriptAgent === 'claude') {
    return decodeClaudeChatTranscriptLine
  }
  if (transcriptAgent === 'codex') {
    return decodeCodexTranscriptLine
  }
  if (transcriptAgent === 'copilot') {
    return decodeCopilotTranscriptLine
  }
  if (transcriptAgent === 'grok') {
    return decodeGrokTranscriptLine
  }
  if (transcriptAgent === 'muse') {
    return decodeMuseTranscriptLine
  }
  if (transcriptAgent === 'omp') {
    return decodeOmpChatTranscriptLine
  }
  return null
}
