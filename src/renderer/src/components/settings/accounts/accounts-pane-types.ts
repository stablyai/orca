import type { ObservedAccountUsage } from '@/lib/provider-accounts/observed-account-plans'
import type { Dispatch, SetStateAction } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type {
  ClaudeAccountSelectResult,
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { CodexConfigSyncStatus } from '#shared/agent-accounts/codex/codex-config-sync-types'
import type { FeatureInteractionId } from '#shared/feature-education/interactions/feature-interaction-catalog'
import type { ProviderAccountRuntimeView } from '../../provider-accounts/provider-account-visibility'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import type { LocalAccountRuntime } from '../../../lib/provider-accounts/account-runtime-label'
import type { AutomaticAccountSwitchProvider } from '#shared/settings/host-owned-settings'
import type { AccountSoftUsageCap } from '#shared/settings/soft-usage-caps'
import type { AccountsPaneOrder } from './accounts-pane-order'

export type AccountsPanePaused = {
  isPaused: (provider: AutomaticAccountSwitchProvider, id: string) => boolean
  toggle: (provider: AutomaticAccountSwitchProvider, id: string) => void
}

export type AccountsPaneSoftUsageCaps = {
  get: (provider: AutomaticAccountSwitchProvider, id: string) => AccountSoftUsageCap | undefined
  set: (
    provider: AutomaticAccountSwitchProvider,
    id: string,
    cap: AccountSoftUsageCap | null
  ) => Promise<void>
}

export type SoftUsageCapTarget = {
  provider: AutomaticAccountSwitchProvider
  id: string
  label: string
  cap: AccountSoftUsageCap | undefined
}

/** Which providers take part in automatic switching. */
export type AccountsPaneSwitchingProviders = {
  isOff: (provider: AutomaticAccountSwitchProvider) => boolean
  save: (provider: AutomaticAccountSwitchProvider, on: boolean) => void
}

export type AccountsPaneCodexResetAction = {
  canRedeem: boolean
  creditCount: number
  isRedeeming: boolean
  /** Account id that owns the active or failed reset so progress never appears on another card. */
  redeemingAccountId?: string | null
  failed: boolean
  onReset: (accountId: string) => void
}

export type AccountsPaneUsageActions = {
  refreshingClaude: boolean
  refreshingCodex: boolean
  refreshClaude: () => void
  refreshCodex: () => void
  codexReset?: AccountsPaneCodexResetAction | null
}

export type AccountsPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<void> | void
  hostScope: SettingsHostScope
  nativeAccounts?: boolean
  onAccountLocationChange?: () => void
  wslSupportedPlatform?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
  accountOwnerPlatform?: NodeJS.Platform | null
  /** Set when the chosen host is a WSL host: this desktop owns that distro's accounts. */
  wslHostDistro?: string | null
}

export type ProviderAccountAction =
  | 'idle'
  | 'adding'
  | `reauth:${string}`
  | `remove:${string}`
  | `select:${string}`

export type RemoveAccountTarget = {
  id: string
  runtime: ProviderAccountRuntimeView
}

export type RenameAccountTarget = {
  provider: 'claude' | 'codex'
  id: string
  email: string
  displayName: string | null
  runtime: ProviderAccountRuntimeView
}

export function renameTargetFor(
  provider: RenameAccountTarget['provider'],
  account: { id: string; email: string; displayName?: string },
  runtime: ProviderAccountRuntimeView
): RenameAccountTarget {
  return {
    provider,
    id: account.id,
    email: account.email,
    displayName: account.displayName ?? null,
    runtime
  }
}

export type ProviderAccountVisibilityOptions = {
  remoteOwner: boolean
  ownerPlatform: NodeJS.Platform | null
}

export type CodexAccountActionRunner = (
  action: ProviderAccountAction,
  operation: () => Promise<CodexRateLimitAccountsState>,
  /** Several lanes when one System default clears host and WSL slots together. */
  actionRuntime?: ProviderAccountRuntimeView | readonly ProviderAccountRuntimeView[]
) => Promise<void>

export type ClaudeAccountActionRunner = (
  action: ProviderAccountAction,
  /** A switch on a server also reports what it did with its running sessions. */
  operation: () => Promise<ClaudeAccountSelectResult>,
  actionRuntime?: ProviderAccountRuntimeView
) => Promise<void>

export type AccountsPaneSectionModel = {
  settings: GlobalSettings
  accountOrder?: AccountsPaneOrder
  pausedAccounts?: AccountsPanePaused
  softUsageCaps?: AccountsPaneSoftUsageCaps
  setSoftUsageCapTarget?: Dispatch<SetStateAction<SoftUsageCapTarget | null>>
  switchingProviders?: AccountsPaneSwitchingProviders
  /** Host whose accounts the pane lists and mutates. */
  accountOwner: RuntimeClientTarget
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<void> | void
  onAccountLocationChange?: () => void
  searchQuery: string
  recordFeatureInteraction: (featureId: FeatureInteractionId) => void
  wslSupportedPlatform: boolean
  wslAvailable: boolean
  wslDistros: string[]
  wslCapabilitiesLoading: boolean
  localAccountRuntime: LocalAccountRuntime
  localAccountRuntimeSentenceLabel: string
  isRemoteAccountScope: boolean
  remoteServerName: string | null
  accountRuntime: LocalAccountRuntime
  accountRuntimeSentenceLabel: string
  accountRuntimeUnavailable: boolean
  accountVisibilityOptions: ProviderAccountVisibilityOptions
  claudeAccounts: ClaudeRateLimitAccountsState
  claudeAction: ProviderAccountAction
  visibleClaudeAccounts: ClaudeRateLimitAccountsState['accounts']
  rosterFailed?: boolean
  reloadRoster?: () => void
  claudeAccountsLoaded?: boolean
  codexAccountsLoaded?: boolean
  systemClaudeActive: boolean
  setRemoveClaudeTarget: Dispatch<SetStateAction<RemoveAccountTarget | null>>
  renameTarget?: RenameAccountTarget | null
  setRenameTarget: Dispatch<SetStateAction<RenameAccountTarget | null>>
  renameAccount: (target: RenameAccountTarget, displayName: string) => Promise<void>
  /** `provider:id` of accounts with a rename in flight. */
  renamingAccountKeys: ReadonlySet<string>
  runClaudeAccountAction: ClaudeAccountActionRunner
  codexAccounts: CodexRateLimitAccountsState
  codexAction: ProviderAccountAction
  codexLoginUrl?: string | null
  visibleCodexAccounts: CodexRateLimitAccountsState['accounts']
  systemCodexActive: boolean
  systemCodexNeedsSignIn: boolean
  systemCodexMissingSignIn: boolean
  systemCodexIdentity: CodexRateLimitAccountsState['systemDefault']
  activeCodexAuthWarning: 'missing-sign-in' | 'stale-sign-in' | null
  activeCodexAccountId: string | null
  codexConfigSync: CodexConfigSyncStatus | null
  codexConfigSyncWarning:
    | 'managed-home-unavailable'
    | 'missing-source'
    | 'blank-source'
    | 'unreadable-source'
    | null
  geminiUsage?: ProviderRateLimits | null
  openCodeUsage?: ProviderRateLimits | null
  openCodeConfigured?: boolean
  codexRateLimits: ProviderRateLimits | null
  codexRateLimitTarget: RateLimitRuntimeTarget
  /** Readings by the account slot each one names, never by roster selection. */
  claudeAccountUsage: ObservedAccountUsage
  /** What the shown server last said about Claude usage, also when it names no login. */
  serverClaudeReading?: ProviderRateLimits | null
  codexAccountUsage: ObservedAccountUsage
  usageActions?: AccountsPaneUsageActions
  setRemoveCodexTarget: Dispatch<SetStateAction<RemoveAccountTarget | null>>
  runCodexAccountAction: CodexAccountActionRunner
  recordOpenCodeSettingEdit: (field: 'cookie' | 'workspaceId' | 'apiKey') => void
}
