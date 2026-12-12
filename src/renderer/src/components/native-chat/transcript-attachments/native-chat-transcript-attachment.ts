import { buildAgentSessionContinuationPrompt } from '../../../../../shared/agent-session/conversation-context/agent-session-continuation'
import {
  AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS,
  isAiVaultDatabaseSession
} from '../../../../../shared/ai-vault/contracts/ai-vault-session-handoff'
import { prepareAiVaultSessionContinuation } from '../../../../../shared/ai-vault/resume/ai-vault-session-continuation'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'

/** The text an attached earlier chat sends: where its transcript is, or its recent messages when no
 *  file can be read, framed as context for the message it goes with. Null when there is nothing. */
export async function buildNativeChatTranscriptAttachment(
  session: AiVaultSession
): Promise<string | null> {
  // A database row names an account-wide store; its host saves just this conversation first.
  const saved = isAiVaultDatabaseSession(session)
    ? await withTimeout(
        window.api.aiVault.prepareSessionHandoff({
          agent: session.agent,
          filePath: session.filePath,
          sessionId: session.sessionId,
          executionHostId: session.executionHostId
        }),
        AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS,
        {}
      )
    : null
  const { source } = prepareAiVaultSessionContinuation({
    session,
    // Only the source is read: the chat this goes to already exists.
    targetWorktreeId: '',
    targetWorkspacePath: '',
    savedTranscriptPath: saved?.transcriptPath
  })
  return buildAgentSessionContinuationPrompt(source, 'focused', true)
}
