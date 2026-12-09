import { AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY } from '../../../../../src/shared/ai-vault/resume/ai-vault-resume-preparation'
import { AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'

/** What this host can fork: a terminal chat's cut transcript, and a chat into a new worktree
 *  (a terminal chat's only with that cut). */
export function mobileForkSupport(
  hostCapabilities: readonly string[] | undefined,
  terminal: boolean
): { terminalForkSupported: boolean; worktreeForkSupported: boolean } {
  const cuts = hostCapabilities?.includes(AI_VAULT_TERMINAL_FORK_CUT_CAPABILITY) === true
  return {
    terminalForkSupported: terminal && cuts,
    worktreeForkSupported:
      hostCapabilities?.includes(AGENT_SESSION_CREATE_FORK_WORKTREE_RUNTIME_CAPABILITY) === true &&
      (!terminal || cuts)
  }
}

/** A terminal chat has no session journal: a reply ends where the next message is yours. */
export function mobileTerminalForkPoints(
  messages: readonly NativeChatMessage[],
  agentWorking: boolean
): Set<string> {
  const ids = new Set<string>()
  messages.forEach((message, index) => {
    const next = messages[index + 1]
    const last = index === messages.length - 1
    if (
      message.role === 'assistant' &&
      message.source === 'transcript' &&
      !message.agentStart &&
      (next ? next.role === 'user' : !agentWorking) &&
      (!last || !agentWorking)
    ) {
      ids.add(message.id)
    }
  })
  return ids
}
