import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams,
  ConversationReferenceRetargetParams,
  ConversationReferenceSchema,
  parseConversationReferenceUri
} from '../../../shared/conversation-reference'
import {
  createLocalConversationReference,
  readLocalConversationReference,
  retargetLocalConversationReference
} from '../../ai-vault/conversation-reference-reader'
import { listAiVaultSessions } from '../../ai-vault/listing/cached-session-list'
import { forwardConversationReference } from '../../ai-vault/conversation-reference-routing'

export function registerConversationReferenceHandlers(
  ipc: IpcHandleRegistrar,
  ensureHost?: () => Promise<void>
): void {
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
      await ensureHost?.()
    }
    return createLocalConversationReference(request, () => listAiVaultSessions({ unlimited: true }))
  })
  ipc.handle('conversation:retargetReference', async (_event, input: unknown) => {
    const request = ConversationReferenceRetargetParams.parse(input)
    const host = parseExecutionHostId(parseConversationReferenceUri(request.reference)?.hostId)
    if (host?.kind === 'runtime') {
      return ConversationReferenceSchema.parse(
        await forwardConversationReference('conversation.retargetReference', request)
      )
    }
    const reference = await retargetLocalConversationReference(request, ensureHost)
    if (!reference) {
      throw new Error('The referenced conversation is not stored on this host.')
    }
    return reference
  })
  ipc.handle('conversation:read', async (_event, input: unknown) => {
    const request = ConversationReferenceReadParams.parse(input)
    return (
      (await readLocalConversationReference(request, undefined, ensureHost)) ??
      forwardConversationReference('conversation.read', request)
    )
  })
}
