import { ensureAgentSessionFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import {
  type RuntimeAgentSessionRpcCaller,
  AGENT_SESSION_OPERATION_FUTURE_SKEW_MS,
  parseAgentSessionOperationTimestamp
} from '../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { colorDeviceOf } from '../../../terminal/view/terminal-view-attribute-store'
import type { RpcContext } from '../../core'
import { requirePersonForLaunchPermission } from '../../callers/person-permission-gate'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  CreateAgentSessionParams,
  EnsureAgentSessionParams
} from '../../../../../shared/rpc-contract/terminal/agent-session-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

async function callerContext(
  context: RpcContext,
  worktree: string | undefined
): Promise<RuntimeAgentSessionRpcCaller> {
  const { pairedDeviceId, clientId, clientKind, signal } = context
  const viewerSupported = terminalImageViewerSupported(context)
  const holder = await context.runtime.parts.tabs.callerTabLists.holderOf(
    worktree,
    context.callerScope
  )
  return {
    ...(holder ? { holder } : {}),
    ...((pairedDeviceId ?? clientId) !== undefined ? { clientId: pairedDeviceId ?? clientId } : {}),
    ...(clientKind !== undefined ? { clientKind } : {}),
    ...(signal ? { signal } : {}),
    colorDevice: colorDeviceOf(context),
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
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: EnsureAgentSessionParams,
    handler: async (params, context): Promise<RpcResultByMethod['terminal.ensureAgentSession']> => {
      if (params.kind === 'explicit') {
        requirePersonForLaunchPermission(context, [params.launchPreferences], params.agentArgs)
      }
      return context.runtime.parts.launches.ensureAgentSession(
        withExecutionHostAgentPresentation(params, context.clientKind),
        await callerContext(context, 'worktree' in params ? params.worktree : undefined)
      )
    }
  }),
  defineLayoutWriteMethod({
    name: 'terminal.createAgentSession',
    requires: ['accounts'],
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: CreateAgentSessionParams,
    handler: async (params, context) => {
      assertOperationTimestampWithinFutureSkew(params.clientOperationId)
      const { agentArgs, launchPreferences, sessionOptions } = params
      requirePersonForLaunchPermission(context, [launchPreferences, sessionOptions], agentArgs)
      return context.runtime.parts.launches.createAgentSession(
        withExecutionHostAgentPresentation(params, context.clientKind),
        await callerContext(context, params.worktree)
      )
    }
  })
]
