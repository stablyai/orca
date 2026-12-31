import type { AiVaultListArgs, AiVaultListResult } from '#shared/ai-vault/contracts/ai-vault-types'
import type {
  ConversationReferenceCreate,
  ConversationReferenceRead
} from '#shared/conversation-reference'
import {
  createLocalConversationReference,
  readLocalConversationReference
} from './conversation-reference-reader'

export function conversationReferenceOperations({
  list,
  ensureHost,
  assertAccess,
  signal
}: {
  list: (args: AiVaultListArgs) => Promise<AiVaultListResult>
  ensureHost?: () => Promise<void>
  assertAccess?: (sessionId: string) => void | Promise<void>
  signal?: AbortSignal
}) {
  return {
    async create(request: ConversationReferenceCreate) {
      if (request.source.kind === 'structured') {
        await assertAccess?.(request.source.sessionId)
        await ensureHost?.()
      }
      return createLocalConversationReference(
        request,
        () => list({ unlimited: true, includeAntigravityIdeSessions: true }),
        assertAccess,
        ensureHost
      )
    },
    async read(request: ConversationReferenceRead) {
      const page = await readLocalConversationReference(request, signal, ensureHost, assertAccess)
      if (!page && request.localOnly) {
        throw new Error('The referenced conversation is unavailable on its source host.')
      }
      return page
    }
  }
}
