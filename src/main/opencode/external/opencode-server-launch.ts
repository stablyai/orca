import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../../acp/launch/acp-structured-launch-resolution'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { openCodeExternalServerUrl } from './opencode-server-http'

const externalTurn = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    turn: z.string(),
    state: z.enum(['started', 'end_turn', 'cancelled', 'error'])
  })
)

export function withExternalOpenCodeServer(
  spec: AcpLaunchSpec,
  resolveLocal: StructuredAgentLaunchPartResolver<AcpStructuredLaunch>
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return async (basis, identity) => {
    const url = openCodeExternalServerUrl(
      spec.agent,
      basis.commandSettings().openCodeExternalServerUrl
    )
    if (!url) {
      return resolveLocal(basis, identity)
    }
    if (basis.readOnly) {
      throw new Error('Read-only tool policy is unavailable on the external OpenCode server')
    }
    const head = agentSessionProviderHandleChainHead(basis.record.providerHandleChain)
    return {
      env: {},
      inheritedEnvToDelete: [],
      launch: {
        spec: {
          ...spec,
          dialect: {
            ...spec.dialect,
            injectedPromptIdentity: true,
            reactiveWakeups: true,
            notification(method, params, at) {
              if (method !== 'opencode/session/execution') {
                return spec.dialect.notification?.(method, params, at)
              }
              const update = externalTurn.safeParse(params).data
              if (!update) {
                return { disposition: 'ignore' }
              }
              return update.state === 'started'
                ? { disposition: 'map', turn: update.turn, started: true }
                : { disposition: 'map', turn: update.turn, end: { stopReason: update.state } }
            }
          }
        },
        command: spec.command,
        prefixArgs: [],
        args: [],
        externalServerUrl: url,
        fullAccess: basis.permissionMode === 'full-access',
        resume: head
          ? {
              sessionId: head.handle.nativeId,
              key: agentSessionProviderHandleKey(head.handle),
              mayBeUnsaved: async () => false,
              lossKeys: []
            }
          : null
      }
    }
  }
}
