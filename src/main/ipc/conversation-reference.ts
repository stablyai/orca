import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams
} from '../../shared/conversation-reference'
import {
  createLocalConversationReference,
  readLocalConversationReference
} from '../ai-vault/conversation-reference-reader'
import { listAiVaultSessions } from '../ai-vault/listing/cached-session-list'
import { forwardConversationReference } from '../ai-vault/conversation-reference-routing'

export type ConversationReferenceHandlerOptions = {
  ensureStructuredSessionOwnership?: () => Promise<void>
  assertStructuredSessionAccess?: (sessionId: string) => void | Promise<void>
}

export function registerConversationReferenceHandlers(
  ipc: IpcHandleRegistrar,
  options?: ConversationReferenceHandlerOptions
): void {
  const ensureHost = options?.ensureStructuredSessionOwnership
  const assertStructuredSessionAccess = options?.assertStructuredSessionAccess
  ipc.handle('conversation:createReference', async (_event, input: unknown) => {
    const request = ConversationReferenceCreateParams.parse(input)
    const host = parseExecutionHostId(request.executionHostId)
    if (host?.kind === 'runtime') {
      return forwardConversationReference('conversation.createReference', request)
    }
    if (host?.kind === 'ssh') {
      throw new Error('Conversation references from this SSH host are not available.')
    }
    if (request.source.kind === 'structured') {
      await assertStructuredSessionAccess?.(request.source.sessionId)
      await ensureHost?.()
    }
    return createLocalConversationReference(
      request,
      () => listAiVaultSessions({ unlimited: true, includeAntigravityIdeSessions: true }),
      assertStructuredSessionAccess,
      ensureHost
    )
  })
  ipc.handle('conversation:read', async (_event, input: unknown) => {
    const request = ConversationReferenceReadParams.parse(input)
    const page = await readLocalConversationReference(
      request,
      undefined,
      ensureHost,
      assertStructuredSessionAccess
    )
    if (page) {
      return page
    }
    if (request.localOnly) {
      throw new Error('The referenced conversation is unavailable on its source host.')
    }
    return forwardConversationReference('conversation.read', request)
  })
}
