// `agentSession.rename` — the user names a chat. The host saves it as the chat's one name, the
// field Session History, tabs and phones read, and the status feed carries it to every client.

import { defineLayoutWriteMethod } from '../../../layout-write-method'
import {
  requireInstalledStructuredHost,
  requireRenameStructuredHost
} from '../creation/structured-agent-session-gate'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import {
  RenameParams,
  SyncCodexTitleParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import { syncCodexTitle } from '../../../../../native-chat/conversation-naming/sync-codex-title'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'

export const STRUCTURED_AGENT_SESSION_RENAME_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentSession.syncCodexTitle',
    permission: 'workspace',
    share: 'not-shared',
    params: SyncCodexTitleParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const conflict = await syncCodexTitle(host.deps, params.sessionId, params.choice)
      return { conflict: conflict ?? null, observed: conflict !== undefined }
    }
  }),
  defineLayoutWriteMethod({
    name: 'agentSession.rename',
    permission: 'workspace',
    share: 'not-shared',
    params: RenameParams,
    handler: async (params, ctx) => {
      const host = await requireRenameStructuredHost(ctx, params.sessionId)
      const expectation =
        params.expectedName !== undefined || params.expectedNameSource !== undefined
          ? {
              ...(params.expectedName !== undefined ? { expectedName: params.expectedName } : {}),
              ...(params.expectedNameSource !== undefined
                ? { expectedNameSource: params.expectedNameSource }
                : {})
            }
          : undefined
      const result = await host.setUserConversationName(
        params.sessionId,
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
