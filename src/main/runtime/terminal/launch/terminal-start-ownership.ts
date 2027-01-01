import { parseResumeInvocations } from '../../../ai-vault/structured-sessions/resume-invocations'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { conversationFamily } from '../../../native-chat/conversation-adoption/structured-conversation-key'
import {
  assertLegacyAiVaultResumeCommandAllowed,
  type ResumeCommandScopeInput
} from '../../../ai-vault/structured-sessions/structured-session-ownership'
import type { StructuredChatHost } from '../../session-tabs/chat/structured-chat-host-contract'

export function assertTerminalStartAllowed(
  chatHost: Pick<StructuredChatHost, 'ensureStructuredAgentSessionHost'>,
  command: string | readonly string[],
  saved?: { launchAgent?: string; resumeProviderSession?: unknown },
  scope?: ResumeCommandScopeInput
): Promise<void> {
  // Saved restores have their own PTY admission. Metadata cannot exempt an unrelated command.
  const provider = saved?.launchAgent
  const session = normalizeAgentProviderSession(saved?.resumeProviderSession)
  if (provider && session) {
    const targets = parseResumeInvocations(command)
    if (
      targets.every(
        ({ provider: agent, target }) =>
          conversationFamily(agent) === conversationFamily(provider) &&
          (target === session.id || target === session.transcriptPath)
      )
    ) {
      return Promise.resolve()
    }
  }
  return assertLegacyAiVaultResumeCommandAllowed(
    command,
    () => chatHost.ensureStructuredAgentSessionHost(),
    scope
  )
}
