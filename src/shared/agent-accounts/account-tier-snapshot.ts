import type { AccountTierBurn } from './account-tier-burn'
import type { AutomaticAccountSwitchProvider } from '../settings/host-owned-settings'
import type { AccountTiers } from '../settings/provider-account-tiers'

export type AccountTiersSnapshot = Partial<
  Record<
    AutomaticAccountSwitchProvider,
    AccountTiers & { reserveAllowed: boolean; burn: AccountTierBurn[] }
  >
>
