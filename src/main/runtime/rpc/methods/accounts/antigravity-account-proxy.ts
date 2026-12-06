import type { AntigravityAccountSetProxyResult } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { AntigravityAccountSetProxyParams } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../../wsl/discovery/wsl-default-distro'
import { defineMethod } from '../../core'
import { releaseIdleAgyChatsForAccount } from './antigravity-chat-backend'

export const antigravityAccountProxyMethod = defineMethod({
  name: 'accounts.antigravitySetProxy',
  permission: 'accounts-admin',
  share: 'not-shared',
  params: AntigravityAccountSetProxyParams,
  handler: async (
    { target, accountId, proxyUrl, proxyBypassRules },
    { runtime }
  ): Promise<AntigravityAccountSetProxyResult> => {
    const service = await getAntigravityAccountService(target)
    const updated = await service.setAccountProxy(accountId, proxyUrl, proxyBypassRules)
    if (target.runtime === 'host') {
      releaseIdleAgyChatsForAccount(accountId)
    }
    const selection = await service.readSelection().catch(() => null)
    const rateLimits = runtime.getUsageRateLimits?.()
    if (selection?.selectedAccountId === accountId) {
      void rateLimits?.refreshForAntigravityAccountChange(target).catch(() => {})
    } else {
      void rateLimits?.syncAntigravityAccountsSnapshot(target).catch(() => {})
    }
    if (target.runtime === 'wsl') {
      const trimmed = target.wslDistro?.trim()
      const resolved =
        trimmed || (await resolveWslDefaultDistro().catch(() => UNRESOLVED_WSL_DEFAULT))
      if (typeof resolved === 'string' && resolved) {
        return { ...updated, resolvedWslDistro: resolved }
      }
    }
    return updated
  }
})
