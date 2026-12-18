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
    return createLocalConversationReference(request, () =>
      listAiVaultSessions({ unlimited: true, includeAntigravityIdeSessions: true })
    )
  })
  ipc.handle('conversation:read', async (_event, input: unknown) => {
    const request = ConversationReferenceReadParams.parse(input)
    return (
      (await readLocalConversationReference(request, undefined, ensureHost)) ??
      forwardConversationReference('conversation.read', request)
    )
  })
}
