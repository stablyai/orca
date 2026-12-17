import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  resolveNativeChatTranscriptAgent,
  type NativeChatTranscriptAgent
} from '../../../../../shared/native-chat/native-chat-agent-support'

// Mirrors nativeChatLineDecoderForAgent without loading every provider's decoder at boot.
const DECODED_TRANSCRIPT_AGENTS: Record<NativeChatTranscriptAgent, boolean> = {
  claude: true,
  codex: true,
  copilot: true,
  grok: true,
  omp: true,
  opencode: false,
  hermes: false
}

/** Whether readWorkerTranscript can read this agent's transcript at all. */
export function canReadWorkerTranscript(agent: AgentType): boolean {
  const transcriptAgent = resolveNativeChatTranscriptAgent(agent)
  return transcriptAgent !== null && DECODED_TRANSCRIPT_AGENTS[transcriptAgent]
}
