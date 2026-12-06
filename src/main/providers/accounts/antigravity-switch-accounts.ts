import { accountSwitchCandidates } from '../../../shared/agent-accounts/account-tier-order'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import type { AccountTiers } from '../../../shared/settings/provider-account-tiers'
import { isAgyCredentialSignedIn } from '../../antigravity/agy-quota-group'
import type { AntigravityAccountService } from '../../antigravity/native-account-service'
import type { AntigravityAccountVault } from '../../antigravity/native-account-store'
import { antigravityOAuthGrant } from '../../antigravity/native-account-usage-schema'

export function readAntigravitySwitchAccounts(
  service: AntigravityAccountService,
  paused: ReadonlySet<string>,
  tiers: AccountTiers | undefined,
  now: number
) {
  return service.runPromptFreeUsageOp(async (readDeps) => {
    const vault = await readDeps.store.read()
    const sourceAccount =
      !vault.pendingAutomaticSelection && vault.selectedAccountId && vault.accounts.length > 1
        ? vault.accounts.find((account) => account.id === vault.selectedAccountId)
        : undefined
    if (!sourceAccount) {
      return undefined
    }
    let sourceGrant: string | undefined
    try {
      sourceGrant = antigravityOAuthGrant(readDeps.parseCredential(sourceAccount.credentials))
    } catch {
      return undefined
    }
    const ordered = normalizeProviderAccountOrder(vault.accounts, vault.accountOrder)
    const backups: {
      account: AntigravityAccountVault['accounts'][number]
      parsed: ReturnType<typeof readDeps.parseCredential>
    }[] = []
    for (const account of accountSwitchCandidates(ordered, vault.selectedAccountId, tiers)) {
      const same = Boolean(sourceAccount.subject && sourceAccount.subject === account.subject)
      if (paused.has(account.id) || same) {
        continue
      }
      try {
        const parsed = readDeps.parseCredential(account.credentials)
        const grant = antigravityOAuthGrant(parsed)
        if (
          isAgyCredentialSignedIn(parsed, now) &&
          !(sourceGrant && grant && sourceGrant === grant)
        ) {
          backups.push({ account, parsed })
        }
      } catch {}
    }
    return backups.length > 0 ? { selectedAccountId: vault.selectedAccountId!, backups } : undefined
  })
}
