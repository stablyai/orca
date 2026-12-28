import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import type { ConversationReferenceCreate } from '#shared/conversation-reference'

export function aiVaultConversationReference(
  session: AiVaultSession,
  title = session.title
): ConversationReferenceCreate {
  return {
    source: session.structuredSession
      ? {
          kind: 'structured',
          sessionId: session.structuredSession.sessionId,
          workspaceId: session.structuredSession.workspaceId
        }
      : {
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
