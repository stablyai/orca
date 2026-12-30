import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, type RpcContext } from '../../core'
import {
  ConversationReferenceCreateParams,
  ConversationReferenceReadParams
} from '#shared/conversation-reference'
import { conversationReferenceOperations } from '../../../../ai-vault/conversation-reference-operations'
import { assertBotGroupSessionAccess } from '../../../../bots/groups/bot-group-session-access'
import {
  getRuntimeDesktopSurface,
  type ConversationReferenceForwardOptions
} from '../../../construction/runtime-desktop-surface'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'

function hostOperations({ runtime, signal }: RpcContext) {
  return conversationReferenceOperations({
    signal,
    list: (args) => runtime.listAiVaultSessions(args, signal),
    ensureHost: () => runtime.parts.chatHost.ensureStructuredAgentSessionHost(),
    assertAccess: (sessionId) => assertBotGroupSessionAccess(runtime, sessionId)
  })
}

function forwardOptionsForCaller({
  signal,
  callerScope,
  pairedDeviceParentId
}: RpcContext): ConversationReferenceForwardOptions | undefined {
  if (callerScope && callerScope.kind !== 'owner') {
    // Remote paired clients may only reach this desktop's own WSL hosts, never unrelated paired servers.
    if (callerScope.kind !== 'runtime-paired' || pairedDeviceParentId !== undefined) {
      throw new Error('The referenced conversation is not available on this host.')
    }
    return {
      ownWslHostsOnly: true,
      ...(signal ? { signal } : {})
    }
  }
  return signal ? { signal } : undefined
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
      const options = forwardOptionsForCaller(context)
      return options ? forward(params, options) : forward(params)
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
          const forward = getRuntimeDesktopSurface().forwardConversationReference
          if (!forward) {
            throw new Error('The referenced conversation is not available on this host.')
          }
          const options = forwardOptionsForCaller(context)
          return options
            ? forward('conversation.read', request, options)
            : forward('conversation.read', request)
        },
        sessionCallerOf(context.orchestrationCaller)?.sessionId
      )
    }
  })
]
