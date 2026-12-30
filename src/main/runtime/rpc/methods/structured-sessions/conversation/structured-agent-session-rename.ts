// `agentSession.rename` — the user names a chat. The host saves it as the chat's one name, the
// field Session History, tabs and phones read, and the status feed carries it to every client.

import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { defineLayoutWriteMethod } from '../../../layout-write-method'
import {
  requireInstalledStructuredHost,
  requireRenameStructuredHost
} from '../creation/structured-agent-session-gate'
import { adoptCodexThreadNames } from '../../../../agent-session/naming/codex-thread-name-adoption'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  AdoptCodexThreadNamesParams,
  RenameParams
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const STRUCTURED_AGENT_SESSION_RENAME_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentSession.adoptCodexThreadNames',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AdoptCodexThreadNamesParams,
    handler: async (
      params,
      ctx
    ): Promise<RpcResultByMethod['agentSession.adoptCodexThreadNames']> => {
      const host = await requireInstalledStructuredHost(ctx)
      await adoptCodexThreadNames(host.deps, params.sessionIds)
      return {}
    }
  }),
  defineLayoutWriteMethod({
    name: 'agentSession.rename',
    permission: 'workspace',
    share: 'not-shared',
    // Rename in the session menu; phones gate on agent-session.rename.phone.v1.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: RenameParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.rename']> => {
      const named = await requireRenameStructuredHost(ctx, params.sessionId)
      // `orca agent list` prints a chat's /clear root; name the session running it now.
      const store = readAgentSessionRecordStore()
      const sessionId =
        (store && lineageLiveSession(store, params.sessionId)?.sessionId) ?? params.sessionId
      const host =
        sessionId === params.sessionId ? named : await requireRenameStructuredHost(ctx, sessionId)
      const expectation =
        params.expectedName !== undefined || params.expectedNameSource !== undefined
          ? {
              ...(params.expectedName !== undefined ? { expectedName: params.expectedName } : {}),
              ...(params.expectedNameSource !== undefined
                ? { expectedNameSource: params.expectedNameSource }
                : {})
            }
          : undefined
      const result = await host.mutations.setUserConversationName(
        sessionId,
        params.name,
        params.legacyAlias ? 'legacy-alias' : 'rename',
        undefined,
        expectation
      )
      if (!result) {
        throw new Error('agent_session_identity_required')
      }
      return { name: result.name, applied: result.applied }
    }
  })
]
