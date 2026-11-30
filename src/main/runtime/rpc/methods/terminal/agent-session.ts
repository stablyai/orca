import { ensureAgentSessionFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import {
  type RuntimeAgentSessionRpcCaller,
  AGENT_SESSION_OPERATION_FUTURE_SKEW_MS,
  parseAgentSessionOperationTimestamp
} from '../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { defineMethod, type RpcContext } from '../../core'
import {
  CreateAgentSessionParams,
  EnsureAgentSessionParams
} from '../../../../../shared/rpc-contract/terminal/agent-session-params'
import {
  SignInAgentOutputParams,
  SignInAgentParams
} from '../../../../../shared/rpc-contract/terminal/agent-sign-in-params'

function callerContext(context: RpcContext): RuntimeAgentSessionRpcCaller {
  const { pairedDeviceId, clientId, clientKind, signal } = context
  const viewerSupported = terminalImageViewerSupported(context)
  return {
    ...((pairedDeviceId ?? clientId) !== undefined ? { clientId: pairedDeviceId ?? clientId } : {}),
    ...(clientKind !== undefined ? { clientKind } : {}),
    ...(signal ? { signal } : {}),
    ...(viewerSupported !== undefined ? { terminalImageViewerSupported: viewerSupported } : {})
  }
}

function withExecutionHostAgentPresentation<T extends { presentation?: 'background' | 'focused' }>(
  params: T,
  clientKind: 'mobile' | 'runtime' | undefined
): T {
  // Paired viewers focus their own mirror; the execution host may have no renderer.
  return clientKind && params.presentation === 'focused'
    ? { ...params, presentation: 'background' }
    : params
}

function assertOperationTimestampWithinFutureSkew(clientOperationId: string): void {
  const timestamp = parseAgentSessionOperationTimestamp(clientOperationId)
  if (timestamp === null || timestamp > Date.now() + AGENT_SESSION_OPERATION_FUTURE_SKEW_MS) {
    // Reject future ids that could appear new after tombstone collection.
    throw new Error('agent_session_operation_invalid')
  }
}

export const AGENT_SESSION_METHODS = [
  defineMethod({
    name: 'terminal.signInAgent',
    requires: ['accounts'],
    permission: 'workspace',
    params: SignInAgentParams,
    handler: (params, context) => {
      const { worktree, ...request } = params
      const { pairedDeviceId, clientId, clientKind, signal } = context
      const caller = pairedDeviceId ?? clientId
      return context.runtime.signInAgent(worktree, request, {
        ...(caller !== undefined ? { clientId: caller } : {}),
        ...(signal ? { signal } : {}),
        // A paired viewer focuses its own mirror; the host's window gets the tab in the background.
        focused: clientKind === undefined
      })
    }
  }),
  defineMethod({
    name: 'terminal.signInAgentOutput',
    permission: 'workspace',
    params: SignInAgentOutputParams,
    handler: async (params, context) => ({
      output: await context.runtime.settledAgentSignInOutput(params.ptyId)
    })
  }),
  defineMethod({
    name: 'terminal.ensureAgentSession',
    requires: ensureAgentSessionFeatureRequirement,
    permission: 'workspace',
    params: EnsureAgentSessionParams,
    handler: (params, context) =>
      context.runtime.ensureAgentSession(
        withExecutionHostAgentPresentation(params, context.clientKind),
        callerContext(context)
      )
  }),
  defineMethod({
    name: 'terminal.createAgentSession',
    requires: ['accounts'],
    permission: 'workspace',
    params: CreateAgentSessionParams,
    handler: (params, context) => {
      assertOperationTimestampWithinFutureSkew(params.clientOperationId)
      return context.runtime.createAgentSession(
        withExecutionHostAgentPresentation(params, context.clientKind),
        callerContext(context)
      )
    }
  })
]
