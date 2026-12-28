import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams,
  ConversationReferenceRetargetParams,
  ConversationReferenceSchema,
  parseConversationReferenceUri
} from '#shared/conversation-reference'
import { conversationReferenceOperations } from '../../ai-vault/conversation-reference-operations'
import { listAiVaultSessions } from '../../ai-vault/listing/cached-session-list'
import { forwardConversationReference } from '../../ai-vault/conversation-reference-routing'

export function registerConversationReferenceHandlers(
  ipc: IpcHandleRegistrar,
  ensureHost: () => Promise<void>,
  assertAccess: (sessionId: string) => void | Promise<void>
): void {
  const local = conversationReferenceOperations({
    list: listAiVaultSessions,
    ensureHost,
    assertAccess
  })
  ipc.handle('aiVault:createConversationReference', async (_event, input: unknown) => {
    const request = ConversationReferenceCreateParams.parse(input)
    const host = parseExecutionHostId(request.executionHostId)
    if (host?.kind === 'runtime') {
      return forwardConversationReference('conversation.createReference', request)
    }
    if (host?.kind === 'ssh') {
      throw new Error('Conversation references from this SSH host are not available.')
    }
    return local.create(request)
  })
  ipc.handle('aiVault:retargetConversationReference', async (_event, input: unknown) => {
    const request = ConversationReferenceRetargetParams.parse(input)
    const host = parseExecutionHostId(parseConversationReferenceUri(request.reference)?.hostId)
    if (host?.kind === 'runtime') {
      return ConversationReferenceSchema.parse(
        await forwardConversationReference('conversation.retargetReference', request)
      )
    }
    return local.retarget(request)
  })
  ipc.handle('aiVault:readConversationReference', async (_event, input: unknown) => {
    const request = ConversationReferenceReadParams.parse(input)
    return local.read(request, (params) =>
      forwardConversationReference('conversation.read', params)
    )
  })
}
