import { OptionsParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { hostForkCancellationRegistry } from '../../../../../native-chat/agent-session-wire/acquisition/fork-operation-cancellation-registry'
import { resolveStructuredForkSourceByteSize } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-fork-source-size'
import { defineMethod } from '../../../core'
import { noteStructuredAgentSessionClose } from './structured-agent-session-close-before-create'
import {
  requireInstalledStructuredHost,
  requireStructuredCapability,
  structuredCallerFor as callerFor
} from './structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_FORK_METHODS = [
  defineMethod({
    name: 'agentSession.forkSourceSize',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: OptionsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.forkSourceSize']> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId, true)
      const byteSize = await resolveStructuredForkSourceByteSize(host, params.sessionId, ctx.signal)
      return { byteSize }
    }
  }),
  defineMethod({
    name: 'agentSession.cancelFork',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: OptionsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.cancelFork']> => {
      requireStructuredCapability(ctx)
      const cancelled = hostForkCancellationRegistry.cancel(
        params.sessionId,
        callerFor(ctx).callerKey
      )
      if (cancelled) {
        noteStructuredAgentSessionClose(params.sessionId, false)
      }
      return { cancelled }
    }
  })
]
