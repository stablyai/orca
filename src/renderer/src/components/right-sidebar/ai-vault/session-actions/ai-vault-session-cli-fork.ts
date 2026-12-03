import { compactIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isAiVaultOwnershipRefusal } from '@/lib/agent-session/resume/history/ai-vault-resume-refusal'
import { aiVaultCliForkHostTooOldMessage } from '@/lib/agent-session/resume/history/ai-vault-session-resume-preparation'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  getAgentForkArgv,
  agentForksThroughChat
} from '../../../../../../shared/agent-launch/startup/agent-resume-argv'
import { isResumableTuiAgent } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import '@/lib/agent-session/resume/history/ai-vault-resume-command'
import { getAiVaultAgentProviderSession } from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'

/** A CLI row forks only through the CLI's own fork argv; a chat additionally forks through its adapter's copy. */
export function aiVaultSessionCliForkWorktreeId(
  session: Pick<AiVaultSession, 'agent' | 'sessionId' | 'filePath' | 'structuredSession'>,
  resume: { worktreeId: string | null | undefined; disabled: boolean }
): string | null {
  if (resume.disabled || !resume.worktreeId) {
    return null
  }
  const providerSession = getAiVaultAgentProviderSession(session)
  if (!providerSession || !isResumableTuiAgent(session.agent)) {
    return null
  }
  const forks =
    Boolean(getAgentForkArgv(session.agent, providerSession)) ||
    Boolean(session.structuredSession && agentForksThroughChat(session.agent))
  return forks ? resume.worktreeId : null
}

/** Older host guards reject forks as second writers; ask for an update on that refusal. */
export function describeAiVaultCliForkFailure(message: string): string {
  const code = compactIpcErrorMessage(message)
  return isAiVaultOwnershipRefusal(message) ? aiVaultCliForkHostTooOldMessage() : (code ?? message)
}
