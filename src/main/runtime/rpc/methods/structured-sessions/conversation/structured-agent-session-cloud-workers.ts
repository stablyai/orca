import { SetCloudWorkersParams } from '#shared/rpc-contract/structured-agent-session/set-cloud-workers-params'
import { defineMethod } from '../../../core'
import { isDesktopPerson } from '../../orchestration/access/desktop-person-caller'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_CLOUD_WORKERS_METHODS = [
  defineMethod({
    name: 'agentSession.setCloudWorkers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SetCloudWorkersParams,
    handler: async (params, ctx) => {
      // An agent must never be able to allow itself this.
      if (!isDesktopPerson(ctx)) {
        throw new Error('Only a person can change this, from the chat in the Orca desktop app.')
      }
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      await host.mutations.setCloudWorkers(params.sessionId, params.value)
      return { ok: true as const }
    }
  })
]
