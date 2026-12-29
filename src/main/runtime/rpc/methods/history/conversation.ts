import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, type RpcContext } from '../../core'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams
} from '#shared/conversation-reference'
import { conversationReferenceOperations } from '../../../../ai-vault/conversation-reference-operations'
import { assertBotGroupSessionAccess } from '../../../../bots/groups/bot-group-session-access'
import { getRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'

function hostOperations({ runtime, signal }: RpcContext) {
  return conversationReferenceOperations({
    signal,
    list: (args) => runtime.listAiVaultSessions(args, signal),
    ensureHost: () => runtime.parts.chatHost.ensureStructuredAgentSessionHost(),
    assertAccess: (sessionId) => assertBotGroupSessionAccess(runtime, sessionId)
  })
}

export const CONVERSATION_METHODS = [
  defineMethod({
    name: 'conversation.createReference',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ConversationReferenceCreateParams,
    handler: (params, context) => {
      const host = parseExecutionHostId(params.executionHostId)
      const forward = getRuntimeDesktopSurface().forwardConversationReferenceCreate
      if (host?.kind !== 'runtime' || !forward) {
        return hostOperations(context).create(params)
      }
      const { signal, callerScope, pairedDeviceParentId } = context
      if (callerScope && callerScope.kind !== 'owner') {
        if (callerScope.kind !== 'runtime-paired' || pairedDeviceParentId !== undefined) {
          throw new Error('The referenced conversation is not available on this host.')
        }
        return forward(params, {
          ownWslHostsOnly: true,
          ...(signal ? { signal } : {})
        })
      }
      return signal ? forward(params, { signal }) : forward(params)
    }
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
