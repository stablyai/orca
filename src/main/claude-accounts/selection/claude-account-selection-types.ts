import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { ClaudeRuntimeAuthService } from '../runtime-auth-service'
import type { ListingRouter, SelectionRouter } from './claude-listing-logins'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type { Store } from '../../persistence/loading-store/store'

export type ClaudeAccountSettings = Pick<
  GlobalSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
  | 'managedAccountDisplayNames'
  | 'automaticAccountSwitchFloors'
>

export type ClaudeAccountStore = Pick<Store, 'updateSettingsAndFlush'> & {
  getSettings: () => ClaudeAccountSettings
  updateSettings: (
    patch: Partial<ClaudeAccountSettings>,
    options?: { notifyListeners?: boolean }
  ) => unknown
}

export type ClaudeAccountRuntime = Pick<
  ClaudeRuntimeAuthService,
  'syncForCurrentSelection' | 'publishAll' | 'removeAccountFolder' | 'prepareAccountFolder'
> & {
  router: SelectionRouter
}

export type ClaudeAccountUsage = Pick<
  RateLimitService,
  'evictInactiveClaudeCache' | 'refreshForClaudeAccountChange'
> &
  Partial<Pick<RateLimitService, 'deleteAccountReadings'>>

// Sign-in only reads the proxy, so selection and registration never see network fields.
export type ClaudeAccountServiceStore = Omit<ClaudeAccountStore, 'getSettings'> & {
  getSettings: () => ClaudeAccountSettings &
    NetworkProxySettings &
    Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>
}

export type ClaudeAccountServiceRuntime = ClaudeAccountRuntime &
  Pick<ClaudeRuntimeAuthService, 'getRuntimeConfigDir'> & { router: ListingRouter }
