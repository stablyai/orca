// Keep legacy hold/release no-ops: sends start agents and idle sweep stops them.
// hold still installs the host for shipped mobile clients before subscribe.
// Remove both methods/allowlist entries only when MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION excludes all callers.

import { defineMethod } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredCleanupHost,
  requireStructuredSessionHost
} from '../creation/structured-agent-session-gate'
import {
  HoldParams,
  ReleaseIdleProviderParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'

export const STRUCTURED_AGENT_SESSION_HOLD_METHODS = [
  defineMethod({
    name: 'agentSession.hold',
    permission: 'workspace',
    share: 'not-shared',
    params: HoldParams,
    handler: async (params, ctx) => {
      await requireInstalledStructuredHost(ctx, params.sessionId)
      return { held: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.release',
    permission: 'workspace',
    share: 'not-shared',
    params: HoldParams,
    handler: async (_params, ctx) => {
      requireStructuredCleanupHost(ctx)
      return { released: true as const }
    }
  }),
  defineMethod({
    name: 'agentSession.releaseIdleProvider',
    permission: 'workspace',
    share: 'not-shared',
    params: ReleaseIdleProviderParams,
    handler: async ({ sessionId, expectedRuntimeFence }, ctx) => {
      const host = requireStructuredSessionHost(ctx, sessionId)
      const released = await host.releaseIdleSession(sessionId, { expectedRuntimeFence })
      return { released: released === true }
    }
  })
]
