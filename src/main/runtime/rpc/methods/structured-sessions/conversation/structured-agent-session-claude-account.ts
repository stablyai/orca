// `agentSession.setClaudeAccount` — the person picks the Claude account one chat runs on. Only the
// chat's record changes: its project's or group's account stays as it is, and the chat's next
// start launches on the new account. A running agent is replaced at the chat's next send, even
// while it still owes work, so no prompt after the pick runs on the old account.

import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { SetClaudeAccountParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-claude-account-params'
import { agentSessionRefusalError } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { takesSessionClaudeAccount } from '../../../../../../shared/agent-accounts/claude/claude-session-account'
import { getClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { noteStructuredAgentSessionAccountRepick } from '../../../../../native-chat/agent-session-wire/delivery/structured-agent-session-outgrown-retirement'

export const STRUCTURED_AGENT_SESSION_CLAUDE_ACCOUNT_METHODS = [
  defineMethod({
    name: 'agentSession.setClaudeAccount',
    permission: 'workspace',
    share: 'not-shared',
    params: SetClaudeAccountParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const record = host.deps.store.getRecord(params.sessionId)
      const router = getClaudeProfileRouter()
      if (!record) {
        throw new Error('agent_session_identity_required')
      }
      // Why: without a router no launch routes accounts, and WSL chats follow their lane.
      if (!router || !takesSessionClaudeAccount(record.provider, record.location)) {
        throw agentSessionRefusalError('structured_agent_session_unsupported', {
          reason: 'hostUnsupported'
        })
      }
      const saved = params.account ? router.savedAccount(params.account.accountId) : null
      if (params.account && (!saved || saved.managedAuthRuntime === 'wsl')) {
        throw agentSessionRefusalError('agent_session_operation_invalid', {
          reason: 'requestMalformed'
        })
      }
      const next = await host.deps.store.updateRecord(params.sessionId, {
        kind: 'claude-account',
        account: params.account,
        now: Date.now()
      })
      noteStructuredAgentSessionAccountRepick(params.sessionId)
      return { accountId: params.account?.accountId ?? null, updatedAt: next.updatedAt }
    }
  })
]
