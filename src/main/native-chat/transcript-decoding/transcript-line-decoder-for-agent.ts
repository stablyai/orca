import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatLineDecoder } from './transcript-decoded-line'
import { resolveNativeChatTranscriptAgent } from '../../../shared/native-chat/native-chat-agent-support'
import { decodeClaudeChatTranscriptLine } from './transcript-line-decoders-claude'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import { createCopilotTranscriptDecoder } from './transcript-line-decoders-copilot'
import { decodeGrokTranscriptLine } from './transcript-line-decoders-grok'
import { decodeMuseTranscriptLine } from './transcript-line-decoders-muse'
import { decodeOmpChatTranscriptLine } from './transcript-line-decoders-omp'

// Keep worker-transcript-capability's agent set in step with these decoders.
export function nativeChatLineDecoderForAgent(
  agent: AgentType,
  scanDirection: 'forward' | 'reverse' = 'forward'
): NativeChatLineDecoder | null {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  if (transcriptAgent === 'claude') {
    return decodeClaudeChatTranscriptLine
  }
  if (transcriptAgent === 'codex') {
    return decodeCodexTranscriptLine
  }
  if (transcriptAgent === 'copilot') {
    return createCopilotTranscriptDecoder(scanDirection)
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
