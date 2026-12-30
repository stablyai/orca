import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  isBuiltInAiVaultAgent,
  type AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { ConversationReferenceCreate } from '#shared/conversation-reference'

export function aiVaultConversationReference(
  session: AiVaultSession,
  title = session.title
): ConversationReferenceCreate | null {
  if (session.structuredSession) {
    return {
      source: {
        kind: 'structured',
        sessionId: session.structuredSession.sessionId,
        workspaceId: session.structuredSession.workspaceId
      },
      title: sliceAtCodeUnitLimit(title, 1024),
      executionHostId: session.executionHostId
    }
  }
  if (!isBuiltInAiVaultAgent(session.agent)) {
    return null
  }
  return {
    source: {
      kind: 'transcript',
      agent: session.agent,
      sessionId: session.sessionId,
      filePath: session.filePath,
      codexHome: session.codexHome
    },
    title: sliceAtCodeUnitLimit(title, 1024),
    executionHostId: session.executionHostId
  }
}
