import type {
  OwnerNotSetUpPlaceholder,
  ProviderRateLimits,
  RateLimitState,
  UsageRateLimitFailureKind,
  UsageRateLimitMetadata
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  createPendingProviderSnapshot,
  hasUsageProviderSettingsForProvider,
  isProviderConfigured,
  isProviderSnapshotPending
} from '../composition/status-bar-provider-visibility'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { describeOwnerNotSetUp } from '../../../../../shared/agent-usage/status-copy/owner-not-set-up-copy'
import type { OwnerAccountsFailure } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'

/** Whose usage the status bar shows: this device, or the remote host that owns the accounts. */
export type OwnerUsageState =
  | { kind: 'local' }
  /** A remote host owns usage and has not answered yet. */
  | { kind: 'remote-pending' }
  | { kind: 'remote'; ownerLabel: string; rateLimits: RateLimitState }
  /** The owning host's usage cannot be verified; no bar may claim numbers. */
  | {
      kind: 'remote-unverifiable'
      ownerLabel: string
      reason: OwnerUsageFailureReason
      /** Last snapshot that host vouched for, so its bars keep their slots. */
      lastKnown: RateLimitState | null
    }

export type OwnerUsageFailureReason = OwnerAccountsFailure | 'unsupported-owner'

type UsageProviderKey = {
  [K in keyof RateLimitState]-?: RateLimitState[K] extends ProviderRateLimits | null ? K : never
}[keyof RateLimitState]

// Why a Record: a new provider is a compile error here, not a silent leak of local numbers.
const USAGE_PROVIDER_IDS: Record<UsageProviderKey, ProviderRateLimits['provider']> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  opencodeGo: 'opencode-go',
  kimi: 'kimi',
  minimax: 'minimax',
  grok: 'grok',
  antigravity: 'antigravity',
  cursor: 'cursor',
  copilot: 'copilot',
  zcode: 'zcode',
  muse: 'muse',
  deepseek: 'deepseek',
  mistralVibe: 'mistral-vibe'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a Record<UsageProviderKey, …>.
export const USAGE_PROVIDER_KEYS = Object.keys(USAGE_PROVIDER_IDS) as UsageProviderKey[]

export const USAGE_PROVIDERS = Object.values(USAGE_PROVIDER_IDS)

export const isFirstReadingPending = (reading: ProviderRateLimits | null | undefined): boolean =>
  reading?.updatedAt === 0 && isProviderSnapshotPending(reading)

/** Providers a machine has yet to read for the first time, from its own snapshot. */
export function pendingFirstReadings(
  published: Partial<RateLimitState>
): ProviderRateLimits['provider'][] {
  const readings = USAGE_PROVIDER_KEYS.map((key) => published[key])
  // Why: a provider the machine skips, such as Codex in a stopped distro, stays null after its first read.
  const hasRead = readings.some((p) => p && p.updatedAt > 0 && p.status !== 'idle')
  return USAGE_PROVIDERS.filter((_, index) => {
    const reading = readings[index]
    return reading === null ? !hasRead : isFirstReadingPending(reading)
  })
}

export function mapProviders(
  build: (key: UsageProviderKey) => ProviderRateLimits | null
): Pick<RateLimitState, UsageProviderKey> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one entry per UsageProviderKey.
  return Object.fromEntries(USAGE_PROVIDER_KEYS.map((key) => [key, build(key)])) as Pick<
    RateLimitState,
    UsageProviderKey
  >
}

export function describeUnverifiableOwner(
  ownerLabel: string,
  reason: OwnerUsageFailureReason,
  t: Translate = translate
): string {
  if (reason === 'unsupported-owner') {
    return t(
      'auto.components.status.bar.tooltip.unsupportedOwner',
      'Usage unavailable for {{server}}',
      { server: ownerLabel }
    )
  }
  if (reason === 'accounts-managed-by-desktop') {
    return t(
      'auto.components.status.bar.tooltip.remoteOwnerManagedByDesktop',
      'Accounts for {{server}} are managed by its host desktop.',
      { server: ownerLabel }
    )
  }
  return reason === 'usage-not-published'
    ? t(
        'auto.components.status.bar.tooltip.remoteOwnerNoUsage',
        'Usage unavailable — {{server}} does not report usage. Update Orca on that host.',
        { server: ownerLabel }
      )
    : t(
        'auto.components.status.bar.tooltip.remoteOwnerUnreachable',
        'Usage unavailable — cannot reach {{server}}',
        { server: ownerLabel }
      )
}

function createOmittedRemoteProviderSnapshot(key: UsageProviderKey): ProviderRateLimits {
  return {
    provider: USAGE_PROVIDER_IDS[key],
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null,
    status: 'unavailable'
  }
}

function adoptRemoteRateLimits(remote: RateLimitState): RateLimitState {
  // Settle provider fields omitted by older hosts as unavailable so newer providers do not stay pending.
  const partial: Partial<RateLimitState> = remote
  return {
    ...remote,
    ...mapProviders((key) =>
      partial[key] === undefined ? createOmittedRemoteProviderSnapshot(key) : partial[key]
    ),
    minimaxCookieConfigured: partial.minimaxCookieConfigured === true,
    minimaxApiKeyConfigured: partial.minimaxApiKeyConfigured === true,
    opencodeGoApiKeyConfigured: partial.opencodeGoApiKeyConfigured === true,
    grokAuthConfigured: partial.grokAuthConfigured === true,
    cursorAuthConfigured: partial.cursorAuthConfigured === true,
    copilotAuthConfigured: partial.copilotAuthConfigured === true,
    zcodePlanApiKeyConfigured: partial.zcodePlanApiKeyConfigured === true,
    deepseekApiKeyConfigured: partial.deepseekApiKeyConfigured === true,
    claudeTarget: partial.claudeTarget ?? { runtime: 'host', wslDistro: null },
    codexTarget: partial.codexTarget ?? { runtime: 'host', wslDistro: null },
    antigravityTarget: partial.antigravityTarget ?? { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: partial.inactiveClaudeAccounts ?? [],
    inactiveCodexAccounts: partial.inactiveCodexAccounts ?? [],
    antigravityAccounts: partial.antigravityAccounts ?? []
  }
}

export function isOwnerReturnToLocal(
  previousOwner: AccountOwner | null,
  owner: AccountOwner | null
): boolean {
  return (
    previousOwner?.target.kind === 'environment' &&
    previousOwner.wslHostDistro === null &&
    owner?.target.kind === 'local' &&
    owner.wslHostDistro === null
  )
}

export function isOwnerNotSetUpPlaceholder(provider: ProviderRateLimits): boolean {
  return provider.usageMetadata?.ownerNotSetUp !== undefined
}

export function isSetUpHere(local: RateLimitState, key: UsageProviderKey): boolean {
  const provider = local[key]
  // Spend alone (an API-key login) is not a setup the owning host could be missing.
  return (
    (provider != null &&
      ((isProviderConfigured(provider) &&
        provider.status !== 'unavailable' &&
        provider.status !== 'fetching') ||
        hasUsageData(provider))) ||
    hasUsageProviderSettingsForProvider(USAGE_PROVIDER_IDS[key], local)
  )
}

// Why: these credentials live in this device's safe storage, so the host cannot reuse them.
export function isSignInSavedHereOnly(local: RateLimitState, key: UsageProviderKey): boolean {
  if (key === 'minimax') {
    return local.minimaxApiKeyConfigured || local.minimaxCookieConfigured
  }
  if (key === 'zcode') {
    return local.zcodePlanApiKeyConfigured === true
  }
  return key === 'deepseek' && local.deepseekApiKeyConfigured === true
}

// Only explicit setup failures qualify; unavailable can also mean an old CLI or an account switch without a reading.
const NOT_SET_UP_FAILURE_KINDS: ReadonlySet<UsageRateLimitFailureKind> = new Set([
  'missing-credentials',
  'cli-unavailable'
])
// Why: these fetchers name every not-set-up answer, so a reasonless `unavailable` is not one.
const NOT_SET_UP_NEEDS_REASON: ReadonlySet<UsageProviderKey> = new Set([
  'minimax',
  'zcode',
  'antigravity',
  'cursor',
  'copilot',
  'muse',
  'deepseek',
  'mistralVibe'
])

/** Null may mean an unfinished or skipped fetch; only positive absence can establish missing host setup. */
function isMissingOnHost(remote: RateLimitState, key: UsageProviderKey): boolean {
  const provider = remote[key]
  if (provider?.status !== 'unavailable' || provider.apiSpend) {
    return false
  }
  const failureKind = provider.usageMetadata?.failureKind
  return (
    (failureKind ? NOT_SET_UP_FAILURE_KINDS.has(failureKind) : !NOT_SET_UP_NEEDS_REASON.has(key)) &&
    // Why: a signed-in Grok account with no quota is also `unavailable`; its flag is not.
    !hasUsageProviderSettingsForProvider(USAGE_PROVIDER_IDS[key], remote)
  )
}

// Older hosts report API-key billing and absent Claude login alike, so describe missing usage without claiming missing setup.
function isClaudeUnknownOnHost(remote: RateLimitState): boolean {
  return (
    remote.claude?.status === 'unavailable' &&
    remote.claude.usageMetadata?.failureKind === 'missing-credentials'
  )
}

function describePlaceholder(
  local: RateLimitState,
  remote: RateLimitState,
  key: UsageProviderKey,
  ownerLabel: string
): OwnerNotSetUpPlaceholder | null {
  if (!isSetUpHere(local, key)) {
    return null
  }
  if (key === 'claude') {
    return isClaudeUnknownOnHost(remote) ? { kind: 'claude-unknown', ownerLabel } : null
  }
  return isMissingOnHost(remote, key)
    ? {
        kind: 'not-configured',
        ownerLabel,
        signInSavedHereOnly: isSignInSavedHereOnly(local, key)
      }
    : null
}

export function ownerPlaceholderSnapshot(
  key: UsageProviderKey,
  error: string,
  usageMetadata: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    ...createPendingProviderSnapshot(USAGE_PROVIDER_IDS[key]),
    error,
    usageMetadata,
    status: 'error'
  }
}

// Keep locally configured provider slots visible without presenting viewer numbers as host usage.
function addNotSetUpPlaceholders(
  local: RateLimitState,
  rawRemote: Partial<RateLimitState>,
  remote: RateLimitState,
  ownerLabel: string
): RateLimitState {
  return {
    ...remote,
    ...mapProviders((key) => {
      if (rawRemote[key] === undefined) {
        return remote[key]
      }
      const ownerNotSetUp = describePlaceholder(local, remote, key, ownerLabel)
      if (!ownerNotSetUp) {
        return remote[key]
      }
      return ownerPlaceholderSnapshot(key, describeOwnerNotSetUp(ownerNotSetUp, translate), {
        ownerNotSetUp
      })
    })
  }
}

// Why: an older host publishes no usage at all; its account services always cover these.
const ACCOUNT_OWNED_PROVIDERS: ReadonlySet<UsageProviderKey> = new Set(['claude', 'codex'])

const isLoadingWithoutReading = (provider: ProviderRateLimits): boolean =>
  provider.status === 'fetching' && !isProviderConfigured(provider)

function isSetUpOnOwner(owner: RateLimitState, key: UsageProviderKey): boolean {
  return (
    ACCOUNT_OWNED_PROVIDERS.has(key) ||
    hasUsageProviderSettingsForProvider(USAGE_PROVIDER_IDS[key], {
      ...owner,
      antigravityConfigured: (owner.antigravityAccounts?.length ?? 0) > 0
    })
  )
}

export function resolveOwnerUsageRateLimits(
  local: RateLimitState,
  owner: OwnerUsageState,
  t?: Translate
): RateLimitState {
  if (owner.kind === 'local') {
    return local
  }
  if (owner.kind === 'remote') {
    return addNotSetUpPlaceholders(
      local,
      owner.rateLimits,
      adoptRemoteRateLimits(owner.rateLimits),
      owner.ownerLabel
    )
  }
  // Why: nothing of the viewer's (numbers or setup flags) may stand in for the remote host.
  if (owner.kind === 'remote-pending') {
    return createEmptyRateLimitState(
      mapProviders((key) => createPendingProviderSnapshot(USAGE_PROVIDER_IDS[key]))
    )
  }
  const message = describeUnverifiableOwner(owner.ownerLabel, owner.reason, t)
  // What the host last said it lacks stays lacking; offline must not offer to sign in to it.
  const base = owner.lastKnown
    ? addNotSetUpPlaceholders(
        local,
        owner.lastKnown,
        adoptRemoteRateLimits(owner.lastKnown),
        owner.ownerLabel
      )
    : null
  const stamp = (key: UsageProviderKey): ProviderRateLimits =>
    ownerPlaceholderSnapshot(key, message, { unverifiableOwner: true })
  if (!base) {
    return createEmptyRateLimitState(
      mapProviders((key) => (ACCOUNT_OWNED_PROVIDERS.has(key) ? stamp(key) : null))
    )
  }
  return {
    ...base,
    ...mapProviders((key) => {
      const provider = base[key]
      // Contact ends every load, but an agent never set up there gets no slot from it.
      if (!provider || (isLoadingWithoutReading(provider) && !isSetUpOnOwner(base, key))) {
        return null
      }
      if (provider.usageMetadata?.ownerNotSetUp?.kind === 'not-configured') {
        return provider
      }
      // Preserve absent slots, but end loading for real fetching slots when contact is lost.
      if (
        provider.status !== 'fetching' &&
        !isProviderConfigured(provider) &&
        !hasUsageData(provider)
      ) {
        return provider
      }
      return stamp(key)
    })
  }
}
