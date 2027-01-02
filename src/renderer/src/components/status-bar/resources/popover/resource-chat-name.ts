import type { ChatAgentMemory } from '#shared/diagnostics/process-stats-types'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'

/** The name a chat's row shows and Name sort uses: the chat's own, else its agent's label. */
export function resourceChatName(chat: ChatAgentMemory, executionHostId?: string): string {
  return chat.name?.trim() || structuredAgentLabel(chat.agent, executionHostId)
}
