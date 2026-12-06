import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { antigravityIsolatedProfileAccountHome } from '../../antigravity/antigravity-isolated-profile'
import { isAgyCredentialSignedIn } from '../../antigravity/agy-quota-group'
import type { AntigravityAccountVault } from '../../antigravity/native-account-store'
import type { AntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import { antigravityOAuthGrant } from '../../antigravity/native-account-usage-schema'
import { accountsAfterInOrder } from '../../../shared/agent-accounts/next-account-in-order'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'

export type AntigravityBackupCandidate = {
  account: AntigravityAccountVault['accounts'][number]
  parsed: AntigravityNativeCredential
}

export function collectEligibleAntigravityBackups(
  vault: AntigravityAccountVault,
  parseCredential: (raw: string) => AntigravityNativeCredential,
  now: number
): { selectedAccountId: string; backups: AntigravityBackupCandidate[] } | undefined {
  const sourceAccount =
    !vault.pendingAutomaticSelection && vault.selectedAccountId && vault.accounts.length > 1
      ? vault.accounts.find((account) => account.id === vault.selectedAccountId)
      : undefined
  if (!sourceAccount) {
    return undefined
  }
  let sourceGrant: string | undefined
  try {
    sourceGrant = antigravityOAuthGrant(parseCredential(sourceAccount.credentials))
  } catch {
    return undefined
  }
  const ordered = normalizeProviderAccountOrder(vault.accounts, vault.accountOrder)
  const backups: AntigravityBackupCandidate[] = []
  for (const account of accountsAfterInOrder(ordered, vault.selectedAccountId)) {
    if (
      account.proxyInvalid ||
      (sourceAccount.subject && sourceAccount.subject === account.subject)
    ) {
      continue
    }
    try {
      const parsed = parseCredential(account.credentials)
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
}

export function resolveExpectedIsolatedAgyHome(
  selectedAccountId: string,
  stateDirectory?: () => string | null
): AgentSessionAccountHome | null {
  try {
    const dir = stateDirectory ? stateDirectory() : getProfileUserDataPath()
    return dir ? antigravityIsolatedProfileAccountHome(dir, selectedAccountId) : null
  } catch {
    return null
  }
}
