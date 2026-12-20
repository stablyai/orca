import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../../shared/native-chat/native-chat-agent-support'
import { decodeClaudeChatTranscriptLine } from './transcript-line-decoders-claude'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import { createCopilotTranscriptDecoder } from './transcript-line-decoders-copilot'
import { decodeGrokTranscriptLine } from './transcript-line-decoders-grok'
import { decodeOmpChatTranscriptLine } from './transcript-line-decoders-omp'

export type NativeChatLineDecoder = ((
  line: string,
  fallbackId: string
) => NativeChatMessage | null) & {
  /** Seed forward dedup from a reverse snapshot's boundary; stateless decoders omit it. */
  primeFromSnapshot?: (messages: readonly NativeChatMessage[]) => void
  /** Clear per-scan dedup state before an independent reverse snapshot reuses this decoder. */
  resetState?: () => void
}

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
  if (transcriptAgent === 'omp') {
    return decodeOmpChatTranscriptLine
  }
  return null
}
