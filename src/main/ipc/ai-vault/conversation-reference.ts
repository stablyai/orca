import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams,
  ConversationReferencePageSchema
} from '#shared/conversation-reference'
import { conversationReferenceOperations } from '../../ai-vault/conversation-reference-operations'
import { listAiVaultSessions } from '../../ai-vault/listing/cached-session-list'
import { forwardConversationReference } from '../../ai-vault/conversation-reference-routing'
import type {
  ConversationReferenceCreate,
  ConversationReferenceRead
} from '#shared/conversation-reference'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

export function registerConversationReferenceHandlers(
  ipc: IpcHandleRegistrar,
  ensureHost: () => Promise<void>,
  assertAccess: (sessionId: string) => void | Promise<void>,
  forward?: (
    method: 'conversation.createReference' | 'conversation.read',
    request: ConversationReferenceCreate | ConversationReferenceRead
  ) => Promise<unknown>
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
      return (
        getRuntimeDesktopSurface().forwardConversationReferenceCreate?.(request) ??
        (forward ?? forwardConversationReference)('conversation.createReference', request)
      )
    }
    if (host?.kind === 'ssh') {
      throw new Error('Conversation references from this SSH host are not available.')
    }
    return local.create(request)
  })
  ipc.handle('aiVault:readConversationReference', async (_event, input: unknown) => {
    const request = ConversationReferenceReadParams.parse(input)
    return local.read(request, async (params) =>
      ConversationReferencePageSchema.parse(
        await (forward ?? forwardConversationReference)('conversation.read', params)
      )
    )
  })
}
