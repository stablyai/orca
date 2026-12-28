import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams
} from '#shared/conversation-reference'
import { conversationReferenceOperations } from '../ai-vault/conversation-reference-operations'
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
  const local = conversationReferenceOperations({
    list: listAiVaultSessions,
    ensureHost: options?.ensureStructuredSessionOwnership,
    assertAccess: options?.assertStructuredSessionAccess
  })
  // Only the desktop owns these pairings. The split backend has no runtime desktop surface.
  ipc.handle('aiVault:routeConversationReference', async (_event, input: unknown) => {
    if (input && typeof input === 'object' && 'source' in input) {
      const request = ConversationReferenceCreateParams.parse(input)
      const host = parseExecutionHostId(request.executionHostId)
      if (host?.kind === 'runtime') {
        return forwardConversationReference('conversation.createReference', request)
      }
      if (host?.kind === 'ssh') {
        throw new Error('Conversation references from this SSH host are not available.')
      }
      return local.create(request)
    }
    const request = ConversationReferenceReadParams.parse(input)
    return (await local.read(request)) ?? forwardConversationReference('conversation.read', request)
  })
}
