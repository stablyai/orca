import { agyUsageLimitAccounts } from '../../../antigravity/agy-usage-limit-accounts'
import { restartIdleAgyChats } from '../../rpc/methods/accounts/antigravity-chat-backend'
import type { usageLimitAccountSources } from './usage-limit-account-usage'

/** agy's saved accounts and sign-in methods share one home, so a hold reads which one starts now. */
export function withSavedAccounts(
  sources: ReturnType<typeof usageLimitAccountSources>,
  readAntigravityChatAuth: () => unknown
) {
  const { witness, ...accounts } = agyUsageLimitAccounts(readAntigravityChatAuth, {
    onDirectLoginChanged: () => restartIdleAgyChats({ runtime: 'host' })
  })
  return {
    ...sources,
    ...accounts,
    accountWitness: (provider: string) => sources.accountWitness(provider) + witness(provider)
  }
}
