import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { ClaudeSessionAccountParams } from '../../../../../../shared/rpc-contract/structured-agent-session/claude-session-account-params'
import type { ClaudeSessionAccountSnapshot } from '../../../../../../shared/agent-session/lifecycle/accounts/claude-session-account'
import { getManagedAccountDisplayName } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { getClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { canChooseClaudeSessionAccount } from '../../../../agent-session/records/claude-session-account-choice'
import { provenAccountId } from '../../../../agent-session/records/agent-session-account-move'

export const CLAUDE_SESSION_ACCOUNT_METHODS = [
  defineMethod({
    name: 'agentSession.claudeAccount',
    requires: ['accounts'],
    permission: 'workspace',
    share: 'not-shared',
    params: ClaudeSessionAccountParams,
    handler: async ({ sessionId, choose }, ctx): Promise<ClaudeSessionAccountSnapshot | null> => {
      if (ctx.callerScope?.kind === 'bot-share') {
        throw new Error('unauthorized')
      }
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const router = getClaudeProfileRouter()
      if (!router) {
        return null
      }
      const settings = ctx.runtime.requireStore().getSettings()
      const accounts = [...router.savedAccounts()]
        .filter((account) => account.managedAuthRuntime !== 'wsl')
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
        .map((account, index) => ({
          id: account.id,
          label:
            getManagedAccountDisplayName(
              settings.managedAccountDisplayNames,
              'claude',
              account.id
            ) ?? account.email,
          number: index + 1,
          available: account.signedOutAt === undefined
        }))
      const read = (): ClaudeSessionAccountSnapshot | null => {
        const record = host.deps.store.getRecord(sessionId)
        if (record?.provider !== 'claude' || record.location.wslDistro !== null) {
          return null
        }
        return {
          accountId: record.claudeAccount
            ? record.claudeAccount.accountId
            : record.launchedAccount
              ? provenAccountId(record)
              : (router.selectedProfile()?.accountId ?? null),
          pinned: record.claudeAccount !== undefined,
          canChoose: canChooseClaudeSessionAccount(record),
          fence: record.lease.runtimeFence,
          accounts
        }
      }
      if (choose) {
        await host.serialize(sessionId, async () => {
          if (
            choose.account?.accountId !== undefined &&
            choose.account.accountId !== null &&
            !accounts.some(
              (account) => account.id === choose.account?.accountId && account.available
            )
          ) {
            throw new Error('claude_account_unavailable')
          }
          await host.deps.store.updateRecord(sessionId, {
            kind: 'claude-account',
            account: choose.account,
            expectedFence: choose.expectedFence
          })
        })
        await host.seedSessionTabs([sessionId])
      }
      return read()
    }
  })
]
