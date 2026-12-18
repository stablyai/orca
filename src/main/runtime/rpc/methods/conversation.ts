import { defineMethod } from '../core'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams
} from '../../../../shared/conversation-reference'
import {
  createLocalConversationReference,
  readLocalConversationReference
} from '../../../ai-vault/conversation-reference-reader'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'

export const CONVERSATION_METHODS = [
  defineMethod({
    name: 'conversation.createReference',
    permission: 'workspace',
    share: 'not-shared',
    params: ConversationReferenceCreateParams,
    handler: async (params, { runtime, signal }) => {
      if (params.source.kind === 'structured') {
        await runtime.ensureStructuredAgentSessionHost()
      }
      return createLocalConversationReference(params, () =>
        runtime.listAiVaultSessions({ unlimited: true }, signal)
      )
    }
  }),
  defineMethod({
    name: 'conversation.read',
    permission: 'workspace',
    share: 'not-shared',
    params: ConversationReferenceReadParams,
    handler: async (params, { runtime, signal }) => {
      const page = await readLocalConversationReference(params, signal, () =>
        runtime.ensureStructuredAgentSessionHost()
      )
      if (page) {
        return page
      }
      if (params.localOnly) {
        throw new Error('The referenced conversation is unavailable on its source host.')
      }
      const forward = getRuntimeDesktopSurface().forwardConversationReference
      if (!forward) {
        throw new Error('The referenced conversation is not available on this host.')
      }
      return forward('conversation.read', params)
    }
  })
]
