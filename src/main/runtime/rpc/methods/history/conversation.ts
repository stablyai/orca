import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, type RpcContext } from '../../core'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceRetargetParams,
  ConversationReferenceReadParams
} from '#shared/conversation-reference'
import { conversationReferenceOperations } from '../../../../ai-vault/conversation-reference-operations'
import { assertBotGroupSessionAccess } from '../../../../bots/groups/bot-group-session-access'
import { getRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'

function hostOperations({ runtime, signal }: RpcContext) {
  return conversationReferenceOperations({
    signal,
    list: (args) => runtime.listAiVaultSessions(args, signal),
    ensureHost: () => runtime.ensureStructuredAgentSessionHost(),
    assertAccess: (sessionId) => assertBotGroupSessionAccess(runtime, sessionId)
  })
}

export const CONVERSATION_METHODS = [
  defineMethod({
    name: 'conversation.retargetReference',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ConversationReferenceRetargetParams,
    handler: (params, context) => hostOperations(context).retarget(params)
  }),
  defineMethod({
    name: 'conversation.createReference',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConversationReferenceCreateParams,
    handler: (params, context) => hostOperations(context).create(params)
  }),
  defineMethod({
    name: 'conversation.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConversationReferenceReadParams,
    handler: async (params, context) => {
      return hostOperations(context).read(
        params,
        async (request) => {
          const { signal, callerScope, pairedDeviceParentId } = context
          const forward = getRuntimeDesktopSurface().forwardConversationReference
          if (!forward) {
            throw new Error('The referenced conversation is not available on this host.')
          }
          if (callerScope && callerScope.kind !== 'owner') {
            // Remote paired clients may only reach this desktop's own WSL hosts, never unrelated paired servers.
            if (callerScope.kind !== 'runtime-paired' || pairedDeviceParentId !== undefined) {
              throw new Error('The referenced conversation is not available on this host.')
            }
            return forward('conversation.read', request, {
              ownWslHostsOnly: true,
              ...(signal ? { signal } : {})
            })
          }
          return signal
            ? forward('conversation.read', request, { signal })
            : forward('conversation.read', request)
        },
        sessionCallerOf(context.orchestrationCaller)?.sessionId
      )
    }
  })
]
