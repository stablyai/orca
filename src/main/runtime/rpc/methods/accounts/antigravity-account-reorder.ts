import { AntigravityAccountReorderParams } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import { defineMethod } from '../../core'
import { withAntigravityChatBackend } from './antigravity-chat-backend'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const antigravityAccountReorderMethod = defineMethod({
  name: 'accounts.antigravityReorder',
  permission: 'accounts-admin',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: AntigravityAccountReorderParams,
  handler: async (
    { target, accountIds },
    { runtime }
  ): Promise<RpcResultByMethod['accounts.antigravityReorder']> => {
    const service = await getAntigravityAccountService(target)
    await service.reorderAccounts(accountIds)
    void runtime.parts.host.accounts
      .usageRateLimits()
      ?.syncAntigravityAccountsSnapshot(target)
      .catch(() => {})
    return withAntigravityChatBackend(runtime, target, await service.listAccounts())
  }
})
