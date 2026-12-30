import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import type { ThreadIdentity } from '#shared/threads/thread-record'

export function openThreadIdentity(
  pane: string,
  workspace: string | undefined,
  agent: string | null | undefined,
  provider: string | undefined
): ThreadIdentity | undefined {
  const chat = chatPaneKeySessionId(pane) ?? undefined
  return workspace && agent
    ? { workspace, agent, pane, ...(chat ? { chat } : provider ? { provider } : {}) }
    : undefined
}
