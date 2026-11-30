import type {
  QoderManagedAccount,
  QoderManagedAccountSummary,
  QoderRateLimitAccountsState,
  QoderSystemDefaultIdentity
} from '../../shared/agent-accounts/managed-account-types'
import { getManagedAccountDisplayName } from '../../shared/agent-accounts/managed-account-display-names'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../shared/agent-accounts/host-system-default-usage'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { QoderRateLimitTarget } from '../rate-limits/service/service-qoder-usage-fetch'
import type { QoderManagedConfigPath } from './qoder-managed-config-path'

export type InactiveQoderAccountInfo = {
  id: string
  configDir: string | null
  provenance: string
  isManagedAccount: boolean
}

export function resolveQoderRateLimitTarget(
  settings: GlobalSettings,
  configPaths: QoderManagedConfigPath
): QoderRateLimitTarget {
  const activeId = settings.activeQoderManagedAccountId
  const account = activeId
    ? settings.qoderManagedAccounts.find((entry) => entry.id === activeId)
    : undefined
  if (account) {
    return {
      configDir: configPaths.assertOwned(account.managedConfigDir, account.id),
      provenance: `managed:${account.id}`,
      isManagedAccount: true,
      readingAccount: { accountId: account.id, runtime: 'host', wslDistro: null }
    }
  }
  return { configDir: null, provenance: 'system', isManagedAccount: false }
}

export function resolveInactiveQoderAccounts(
  settings: GlobalSettings,
  configPaths: QoderManagedConfigPath
): InactiveQoderAccountInfo[] {
  const activeId = settings.activeQoderManagedAccountId
  const inactive: InactiveQoderAccountInfo[] = []
  for (const account of settings.qoderManagedAccounts) {
    if (account.id === activeId) {
      continue
    }
    try {
      const configDir = configPaths.assertOwned(account.managedConfigDir, account.id)
      inactive.push({
        id: account.id,
        configDir,
        provenance: `managed:${account.id}`,
        isManagedAccount: true
      })
    } catch {
      // Ignore unowned/invalid paths.
    }
  }
  if (activeId) {
    inactive.push({
      id: HOST_SYSTEM_DEFAULT_USAGE_IDS.qoder,
      configDir: null,
      provenance: 'system',
      isManagedAccount: false
    })
  }
  return inactive
}

export function qoderIdentityLabel(identity: QoderSystemDefaultIdentity): string {
  return identity.email || identity.username || 'Qoder account'
}

export function toQoderManagedAccountSummary(
  account: QoderManagedAccount,
  names: GlobalSettings['managedAccountDisplayNames']
): QoderManagedAccountSummary {
  const displayName = getManagedAccountDisplayName(names, 'qoder', account.id)
  return {
    id: account.id,
    email: account.email,
    ...(displayName ? { displayName } : {}),
    username: account.username ?? null,
    userType: account.userType ?? null,
    orgId: account.orgId ?? null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastAuthenticatedAt: account.lastAuthenticatedAt
  }
}

export function buildQoderAccountsState(
  settings: GlobalSettings,
  systemDefault?: QoderSystemDefaultIdentity
): QoderRateLimitAccountsState {
  const activeAccountId =
    settings.activeQoderManagedAccountId &&
    settings.qoderManagedAccounts.some(
      (account) => account.id === settings.activeQoderManagedAccountId
    )
      ? settings.activeQoderManagedAccountId
      : null
  return {
    accounts: settings.qoderManagedAccounts.map((account) =>
      toQoderManagedAccountSummary(account, settings.managedAccountDisplayNames)
    ),
    activeAccountId,
    ...(systemDefault ? { systemDefault } : {})
  }
}
