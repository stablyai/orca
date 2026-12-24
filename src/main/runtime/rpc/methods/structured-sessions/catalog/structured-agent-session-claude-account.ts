import {
  supportsSessionClaudeAccount,
  type AgentSessionClaudeAccount
} from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'
import {
  agentSessionAccountHomePath,
  requireLegacyAgentSessionAccountHome
} from '../../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeAccountPinFor } from '../../../../../claude-accounts/profiles/routing/claude-account-pins'
import { getSelectedClaudeAccountIdForTarget } from '../../../../../claude-accounts/selection/runtime-selection'
import {
  claudeChatPinAnswer,
  readClaudeChatAccount
} from '../../../../../claude-accounts/chat-account/claude-chat-account'
import {
  keptAgentHome,
  keptClaudeAgentAccountRecipe
} from '../../../../../claude/relay/claude-kept-agent-account'
import { defineMethod } from '../../../core'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'

export const STRUCTURED_AGENT_SESSION_CLAUDE_ACCOUNT_METHODS = [
  defineMethod({
    name: 'agentSession.claudeAccount',
    permission: 'workspace',
    // The owner's account names stay off a teammate's copy.
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: OptionsParams,
    handler: async ({ sessionId }, ctx): Promise<AgentSessionClaudeAccount> => {
      // A workspace-tier teammate is admitted by its table, so refuse the owner's names here too.
      if (botShareScopeOf(ctx)) {
        return { status: 'none' }
      }
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const record = host.deps.store.getRecord(sessionId)
      if (!record) {
        return { status: 'none', recordMissing: true }
      }
      if (!supportsSessionClaudeAccount(record)) {
        return { status: 'none' }
      }
      const settings = ctx.runtime.requireStore().getSettings()
      const pin = claudeAccountPinFor(record.location, sessionId)
      const router = getClaudeProfileRouter()
      if (!router) {
        return { status: 'none', ...claudeChatPinAnswer(settings, pin) }
      }
      const recordHome = (
        keptAgentHome(keptClaudeAgentAccountRecipe(record)) ??
        requireLegacyAgentSessionAccountHome(record.accountHome)
      ).path
      // `identity`: a signed-out pinned account is still named, as the send would name it.
      const launchHome =
        agentSessionAccountHomePath(
          (await host.deps.launchAccountHome?.(record, 'identity').catch(() => null)) ?? null
        ) ?? recordHome
      return readClaudeChatAccount({
        record,
        router,
        settings,
        launchHome,
        recordHome,
        launchAccountId: pin ?? getSelectedClaudeAccountIdForTarget(settings, { runtime: 'host' }),
        pinned: pin !== null
      })
    }
  })
]
