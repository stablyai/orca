import { readWithConversationActivity } from './conversation-reference-activity'
import type { AiVaultListArgs, AiVaultListResult } from '#shared/ai-vault/contracts/ai-vault-types'
import type {
  ConversationReferenceCreate,
  ConversationReferenceRead,
  ConversationReferencePage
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
  ensureHost: () => Promise<void>
  assertAccess: (sessionId: string) => void | Promise<void>
  signal?: AbortSignal
}) {
  return {
    async create(request: ConversationReferenceCreate) {
      return createLocalConversationReference(
        request,
        () => list({ unlimited: true, includeAntigravityIdeSessions: true, includeArchived: true }),
        assertAccess,
        ensureHost
      )
    },
    async read(
      request: ConversationReferenceRead,
      forward: (params: ConversationReferenceRead) => Promise<ConversationReferencePage>,
      caller?: string
    ) {
      if (request.activity || caller) {
        await ensureHost()
      }
      return readWithConversationActivity(
        request,
        async (params) => {
          const page = await readLocalConversationReference(
            params,
            signal,
            ensureHost,
            assertAccess
          )
          if (page) {
            return page
          }
          if (params.localOnly || request.localOnly) {
            throw new Error('The referenced conversation is unavailable on its source host.')
          }
          return forward(params)
        },
        assertAccess,
        caller
      )
    }
  }
}
