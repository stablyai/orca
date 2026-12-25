import type { StructuredAgentSessionResumeSource } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { ClaudeAccountBinding } from '../../../../../../shared/agent-accounts/claude/claude-account-binding'

export type ChatOrigin = {
  forkFrom?: { sessionId: string; throughItemId: string }
  resumeFrom?: StructuredAgentSessionResumeSource
  /** Claude: a saved account of this host for this chat alone, in place of its project's. */
  claudeAccount?: ClaudeAccountBinding
}

/** What a new chat starts from. A fork or an adopted conversation keeps the account its history is
 *  in, so only a fresh chat names one. */
export function chatOrigin({ forkFrom, resumeFrom, claudeAccount }: ChatOrigin): ChatOrigin {
  return {
    ...(claudeAccount && !forkFrom && !resumeFrom ? { claudeAccount } : {}),
    ...(resumeFrom ? { resumeFrom } : {}),
    ...(forkFrom ? { forkFrom } : {})
  }
}
