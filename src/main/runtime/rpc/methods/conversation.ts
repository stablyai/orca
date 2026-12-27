import { defineMethod } from '../core'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams
} from '../../../../shared/conversation-reference'
import {
  createLocalConversationReference,
  readLocalConversationReference
} from '../../../ai-vault/conversation-reference-reader'
import { assertBotGroupSessionAccess } from '../../../bots/groups/bot-group-session-access'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'

export const CONVERSATION_METHODS = [
  defineMethod({
    name: 'conversation.createReference',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConversationReferenceCreateParams,
    handler: async (params, { runtime, signal }) => {
      const assertStructuredAccess = (sessionId: string): void =>
        assertBotGroupSessionAccess(runtime, sessionId)
      if (params.source.kind === 'structured') {
        assertStructuredAccess(params.source.sessionId)
        await runtime.ensureStructuredAgentSessionHost()
      }
      return createLocalConversationReference(
        params,
        () =>
          runtime.listAiVaultSessions(
            { unlimited: true, includeAntigravityIdeSessions: true },
            signal
          ),
        assertStructuredAccess,
        () => runtime.ensureStructuredAgentSessionHost()
      )
    }
  }),
  defineMethod({
    name: 'conversation.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConversationReferenceReadParams,
    handler: async (params, { runtime, signal, callerScope, pairedDeviceParentId }) => {
      const page = await readLocalConversationReference(
        params,
        signal,
        () => runtime.ensureStructuredAgentSessionHost(),
        (sessionId) => assertBotGroupSessionAccess(runtime, sessionId)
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
      if (callerScope && callerScope.kind !== 'owner') {
        // Remote paired clients may only reach this desktop's own WSL hosts, never unrelated paired servers.
        if (callerScope.kind !== 'runtime-paired' || pairedDeviceParentId !== undefined) {
          throw new Error('The referenced conversation is not available on this host.')
        }
        return forward('conversation.read', params, {
          ownWslHostsOnly: true,
          ...(signal ? { signal } : {})
        })
      }
      return signal
        ? forward('conversation.read', params, { signal })
        : forward('conversation.read', params)
    }
  })
]
