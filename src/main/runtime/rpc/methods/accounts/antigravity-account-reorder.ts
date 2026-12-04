import { AntigravityAccountReorderParams } from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import { defineMethod } from '../../core'
import { withAntigravityChatBackend } from './antigravity-chat-backend'

export const antigravityAccountReorderMethod = defineMethod({
  name: 'accounts.antigravityReorder',
  permission: 'accounts-admin',
  share: 'not-shared',
  params: AntigravityAccountReorderParams,
  handler: async ({ target, accountIds }, { runtime }) => {
    if (runtime.requireStore().getSettings().experimentalAccountSwitching !== true) {
      throw new Error('Account switching experiment is disabled')
    }
    const service = await getAntigravityAccountService(target)
    await service.reorderAccounts(accountIds)
    void runtime
      .getUsageRateLimits?.()
      ?.syncAntigravityAccountsSnapshot(target)
      .catch(() => {})
    return withAntigravityChatBackend(runtime, target, await service.listAccounts())
  }
})
