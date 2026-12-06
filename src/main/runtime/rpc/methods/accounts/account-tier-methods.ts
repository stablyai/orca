import { defineMethod, notShared } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  calculateAccountTierBurn,
  type AccountTierUsage
} from '../../../../../shared/agent-accounts/account-tier-burn'
import { normalizeProviderAccountOrder } from '../../../../../shared/agent-accounts/provider-account-order'
import { getObservedAccountUsage } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../../../shared/settings/paused-accounts'
import {
  AccountTiersReadParams,
  AccountTiersReserveParams,
  AccountTiersSetParams
} from '../../../../../shared/rpc-contract/accounts/account-tiers-params'
import type { AccountTiersSnapshot } from '../../../../../shared/agent-accounts/account-tier-snapshot'
import { normalizeClaudeRuntimeSelection } from '../../../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../../../codex-accounts/account-management/runtime-selection'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import { storedAntigravityReading } from '../../../../antigravity/native-account-usage-schema'

const host = { runtime: 'host', wslDistro: null } as const

async function readTierSnapshot(
  runtime: OrcaRuntimeService,
  providers: readonly AutomaticAccountSwitchProvider[]
): Promise<AccountTiersSnapshot> {
  const settings = runtime.requireStore().getSettings()
  const now = Date.now()
  const result: AccountTiersSnapshot = {}
  for (const provider of providers) {
    const config = settings.providerAccountTiers?.[provider] ?? { tiers: [], accountTier: {} }
    const paused = readPausedAccountIds(settings, provider)
    const cooldowns = settings.accountCooldowns?.[provider]
    let accounts: AccountTierUsage[] = []
    let activeId: string | null = null
    if (config.tiers.length && provider === 'antigravity') {
      const service = await getAntigravityAccountService(host)
      const usage = await service.runPromptFreeUsageOp(async ({ store }) => {
        const vault = await store.read()
        return {
          activeId: vault.selectedAccountId,
          accounts: normalizeProviderAccountOrder(vault.accounts, vault.accountOrder).map(
            (account) => ({
              id: account.id,
              reading: storedAntigravityReading(account, host),
              paused: paused.has(account.id),
              cooldownUntil: Math.max(
                cooldowns?.[`${account.id}:all`] ?? 0,
                cooldowns?.[`${account.id}:gemini`] ?? 0,
                cooldowns?.[`${account.id}:3p`] ?? 0
              )
            })
          )
        }
      }, 'parallel')
      if (usage) {
        accounts = usage.accounts
        activeId = usage.activeId
      }
    } else if (config.tiers.length && provider !== 'antigravity') {
      const claude = provider === 'claude'
      activeId = (claude ? normalizeClaudeRuntimeSelection : normalizeCodexRuntimeSelection)(
        settings
      ).host
      const roster = claude
        ? settings.claudeManagedAccounts?.filter((account) => account.managedAuthRuntime !== 'wsl')
        : settings.codexManagedAccounts?.filter((account) => account.managedHomeRuntime !== 'wsl')
      const observations = runtime.getUsageRateLimits()?.cachedAccountUsage(provider, true)
      accounts = normalizeProviderAccountOrder<{ id: string }>(
        roster ?? [],
        settings.providerAccountOrder?.[provider]
      ).map(({ id }) => ({
        id,
        reading: observations && getObservedAccountUsage(observations, { ...host, accountId: id }),
        paused: paused.has(id),
        cooldownUntil: cooldowns?.[id]
      }))
    }
    result[provider] = {
      ...config,
      reserveAllowed: settings.reserveAllowed?.[provider] === true,
      burn: config.tiers.length ? calculateAccountTierBurn(config, accounts, activeId, now) : []
    }
  }
  return result
}

export const ACCOUNT_TIER_METHODS = [
  defineMethod({
    name: 'accounts.tiers',
    ...notShared('workspace'),
    params: AccountTiersReadParams,
    handler: ({ provider }, { runtime }) =>
      readTierSnapshot(runtime, provider ? [provider] : AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS)
  }),
  defineMethod({
    name: 'accounts.tiersSet',
    ...notShared('accounts-admin'),
    params: AccountTiersSetParams,
    handler: async ({ provider, ...config }, { runtime }) => {
      await runtime.updateClientSettings({ providerAccountTiers: { [provider]: config } })
      return readTierSnapshot(runtime, [provider])
    }
  }),
  defineMethod({
    name: 'accounts.tiersReserve',
    ...notShared('accounts-admin'),
    params: AccountTiersReserveParams,
    handler: async ({ provider, allow }, { runtime }) => {
      await runtime.updateClientSettings({ reserveAllowed: { [provider]: allow } })
      return readTierSnapshot(runtime, [provider])
    }
  })
]
