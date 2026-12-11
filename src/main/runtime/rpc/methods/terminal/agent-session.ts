import { ensureAgentSessionFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import {
  type RuntimeAgentSessionRpcCaller,
  AGENT_SESSION_OPERATION_FUTURE_SKEW_MS,
  parseAgentSessionOperationTimestamp
} from '../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  CreateAgentSessionParams,
  EnsureAgentSessionParams
} from '../../../../../shared/rpc-contract/terminal/agent-session-params'
import { withAgentKeyLaunchEnv } from '../../../../../shared/agent-api-keys/agent-key-launch-env'

async function callerContext(
  context: RpcContext,
  worktree: string | undefined
): Promise<RuntimeAgentSessionRpcCaller> {
  const { pairedDeviceId, clientId, clientKind, signal } = context
  const viewerSupported = terminalImageViewerSupported(context)
  const holder = await context.runtime.tabListHolderOf(worktree, context.callerScope)
  return {
    ...(holder ? { holder } : {}),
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

/** Carried keys ride the account env the launch already merges over its plan; nothing downstream keeps the request. */
export function withKeyEnvFolded<
  T extends { accountEnv?: Record<string, string>; keyEnv?: Record<string, string> }
>(params: T): T {
  if (!params.keyEnv) {
    return params
  }
  // An Orca Cloud VM never takes a desktop's keys (they would sit here in plaintext); its agents
  // get Cloud secrets as egress placeholders instead. The desktop already withholds them.
  if (process.env.ORCA_IS_CLOUD === '1') {
    return { ...params, keyEnv: undefined }
  }
  const accountEnv = withAgentKeyLaunchEnv(params.accountEnv, params.keyEnv)
  const folded: T = { ...params, keyEnv: undefined, ...(accountEnv ? { accountEnv } : {}) }
  return folded
}

function assertOperationTimestampWithinFutureSkew(clientOperationId: string): void {
  const timestamp = parseAgentSessionOperationTimestamp(clientOperationId)
  if (timestamp === null || timestamp > Date.now() + AGENT_SESSION_OPERATION_FUTURE_SKEW_MS) {
    // The replay fence lives until the id's timestamp passes; bound how long a wrong clock holds it.
    throw new Error('agent_session_operation_invalid')
  }
}

export const AGENT_SESSION_METHODS = [
  defineLayoutWriteMethod({
    name: 'terminal.ensureAgentSession',
    requires: ensureAgentSessionFeatureRequirement,
    permission: 'workspace',
    share: 'not-shared',
    params: EnsureAgentSessionParams,
    handler: async (params, context) =>
      context.runtime.ensureAgentSession(
        withExecutionHostAgentPresentation(
          params.kind === 'explicit' ? withKeyEnvFolded(params) : params,
          context.clientKind
        ),
        await callerContext(context, 'worktree' in params ? params.worktree : undefined)
      )
  }),
  defineLayoutWriteMethod({
    name: 'terminal.createAgentSession',
    requires: ['accounts'],
    permission: 'workspace',
    share: 'not-shared',
    params: CreateAgentSessionParams,
    handler: async (params, context) => {
      assertOperationTimestampWithinFutureSkew(params.clientOperationId)
      return context.runtime.createAgentSession(
        withExecutionHostAgentPresentation(withKeyEnvFolded(params), context.clientKind),
        await callerContext(context, params.worktree)
      )
    }
  })
]
