// Keep legacy hold/release no-ops: sends start agents and idle sweep stops them.
// hold still installs the host for shipped mobile clients before subscribe.
// Remove both methods/allowlist entries only when MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION excludes all callers.

import { defineMethod } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredCleanupHost
} from '../creation/structured-agent-session-gate'
import { HoldParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_HOLD_METHODS = [
  defineMethod({
    name: 'agentSession.hold',
    permission: 'workspace',
    share: 'not-shared',
    // No-ops on a current host; kept until MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION passes the
    // mobile builds that still call them.
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: true }
    },
    params: HoldParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.hold']> => {
      await requireInstalledStructuredHost(ctx, params.sessionId)
      return { held: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.release',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: true }
    },
    params: HoldParams,
    handler: async (_params, ctx): Promise<RpcResultByMethod['agentSession.release']> => {
      requireStructuredCleanupHost(ctx)
      return { released: true as const }
    }
  })
]
