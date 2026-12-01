import type {
  OwnerNotSetUpPlaceholder,
  ProviderRateLimits,
  RateLimitState,
  UsageRateLimitFailureKind,
  UsageRateLimitMetadata
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { copilotUnconfirmedUsage } from '../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  createPendingProviderSnapshot,
  hasUsageProviderSettingsForProvider,
  isProviderConfigured
} from '../composition/status-bar-provider-visibility'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { describeOwnerNotSetUp } from '../../../../../shared/agent-usage/status-copy/owner-not-set-up-copy'
import type { OwnerAccountsFailure } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'

type OptionalRemoteProviderKey = 'zcode' | 'muse' | 'copilot'

/** Older hosts may leave optional providers out. Required providers stay on the object. */
export type RemoteOwnerRateLimits = Omit<RateLimitState, OptionalRemoteProviderKey> &
  Partial<Pick<RateLimitState, OptionalRemoteProviderKey>>

/**
 * What the bar shows after adoption.
 * An omitted optional provider is undefined, an explicit null is pending, and a snapshot is that object.
 */
export type DisplayedOwnerRateLimits = Omit<RateLimitState, OptionalRemoteProviderKey> & {
  zcode?: ProviderRateLimits | null
  muse?: ProviderRateLimits | null
  copilot?: ProviderRateLimits | null
}

/** Whose usage the status bar shows: this device, or the remote host that owns the accounts. */
export type OwnerUsageState =
  | { kind: 'local' }
  /** A remote host owns usage and has not answered yet. */
  | { kind: 'remote-pending' }
  | { kind: 'remote'; ownerLabel: string; rateLimits: RemoteOwnerRateLimits }
  /** The owning host's usage cannot be verified; no bar may claim numbers. */
  | {
      kind: 'remote-unverifiable'
      ownerLabel: string
      reason: OwnerUsageFailureReason
      /** Last snapshot that host vouched for, so its bars keep their slots. */
      lastKnown: RemoteOwnerRateLimits | null
    }

export type OwnerUsageFailureReason = OwnerAccountsFailure | 'unsupported-owner'

type UsageProviderKey = {
  [K in keyof RateLimitState]-?: RateLimitState[K] extends ProviderRateLimits | null ? K : never
}[keyof RateLimitState]

// Why a Record: a new provider is a compile error here, not a silent leak of local numbers.
const USAGE_PROVIDER_IDS: Record<UsageProviderKey, ProviderRateLimits['provider']> = {
  claude: 'claude',
  codex: 'codex',
  opencodeGo: 'opencode-go',
  kimi: 'kimi',
  minimax: 'minimax',
  grok: 'grok',
  antigravity: 'antigravity',
  cursor: 'cursor',
  zcode: 'zcode',
  muse: 'muse',
  copilot: 'copilot'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a Record<UsageProviderKey, …>.
const USAGE_PROVIDER_KEYS = Object.keys(USAGE_PROVIDER_IDS) as UsageProviderKey[]

export function mapProviders(
  build: (key: UsageProviderKey) => ProviderRateLimits | null
): Pick<RateLimitState, UsageProviderKey> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one entry per UsageProviderKey.
  return Object.fromEntries(USAGE_PROVIDER_KEYS.map((key) => [key, build(key)])) as Pick<
    RateLimitState,
    UsageProviderKey
  >
}

function mapDisplayedProviders(
  build: (key: UsageProviderKey) => ProviderRateLimits | null | undefined
): Pick<DisplayedOwnerRateLimits, UsageProviderKey> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one entry per UsageProviderKey.
  return Object.fromEntries(USAGE_PROVIDER_KEYS.map((key) => [key, build(key)])) as Pick<
    DisplayedOwnerRateLimits,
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

function adoptRemoteRateLimits(remote: RemoteOwnerRateLimits): DisplayedOwnerRateLimits {
  // Default fields omitted by older hosts without substituting viewer credentials or usage.
  // Optional providers keep undefined. Null stays pending, so an old host that leaves the key
  // out does not hide the setup CTA the way an explicit null does. A snapshot keeps its identity,
  // except Copilot: a remote allowance is not a confirmed account's remaining credits.
  return {
    ...remote,
    claude: remote.claude ?? null,
    codex: remote.codex ?? null,
    opencodeGo: remote.opencodeGo ?? null,
    kimi: remote.kimi ?? null,
    minimax: remote.minimax ?? null,
    grok: remote.grok ?? null,
    cursor: remote.cursor ?? null,
    zcode: remote.zcode,
    muse: remote.muse,
    copilot:
      remote.copilot == null ? remote.copilot : copilotUnconfirmedUsage(remote.copilot.updatedAt),
    minimaxCookieConfigured: remote.minimaxCookieConfigured === true,
    minimaxApiKeyConfigured: remote.minimaxApiKeyConfigured === true,
    opencodeGoApiKeyConfigured: remote.opencodeGoApiKeyConfigured === true,
    grokAuthConfigured: remote.grokAuthConfigured === true,
    cursorAuthConfigured: remote.cursorAuthConfigured === true,
    zcodePlanApiKeyConfigured: remote.zcodePlanApiKeyConfigured === true,
    claudeTarget: remote.claudeTarget ?? { runtime: 'host', wslDistro: null },
    codexTarget: remote.codexTarget ?? { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: remote.inactiveClaudeAccounts ?? [],
    inactiveCodexAccounts: remote.inactiveCodexAccounts ?? []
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

function isSetUpHere(local: RateLimitState, key: UsageProviderKey): boolean {
  const provider = local[key]
  return (
    (provider != null && (isProviderConfigured(provider) || hasUsageData(provider))) ||
    hasUsageProviderSettingsForProvider(USAGE_PROVIDER_IDS[key], local)
  )
}

// Why: these credentials live in this device's safe storage, so the host cannot reuse them.
function isSignInSavedHereOnly(local: RateLimitState, key: UsageProviderKey): boolean {
  return key === 'minimax'
    ? local.minimaxApiKeyConfigured || local.minimaxCookieConfigured
    : key === 'zcode' && local.zcodePlanApiKeyConfigured === true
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
  'muse',
  'copilot'
])

/** Null may mean an unfinished or skipped fetch; only positive absence can establish missing host setup. */
function isMissingOnHost(remote: DisplayedOwnerRateLimits, key: UsageProviderKey): boolean {
  const provider = remote[key]
  if (provider?.status !== 'unavailable') {
    return false
  }
  const failureKind = provider.usageMetadata?.failureKind
  return (
    (failureKind ? NOT_SET_UP_FAILURE_KINDS.has(failureKind) : !NOT_SET_UP_NEEDS_REASON.has(key)) &&
    // Why: a signed-in Grok account with no quota is also `unavailable`; its flag is not.
    !hasUsageProviderSettingsForProvider(USAGE_PROVIDER_IDS[key], remote)
  )
}

// API-key billing and absent Claude login share a response, so describe missing usage without claiming missing setup.
function isClaudeUnknownOnHost(remote: DisplayedOwnerRateLimits): boolean {
  return (
    remote.claude?.status === 'unavailable' &&
    remote.claude.usageMetadata?.failureKind === 'missing-credentials'
  )
}

function describePlaceholder(
  local: RateLimitState,
  remote: DisplayedOwnerRateLimits,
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
  remote: DisplayedOwnerRateLimits,
  ownerLabel: string
): DisplayedOwnerRateLimits {
  return {
    ...remote,
    ...mapDisplayedProviders((key) => {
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

export function resolveOwnerUsageRateLimits(
  local: RateLimitState,
  owner: OwnerUsageState,
  t?: Translate
): DisplayedOwnerRateLimits {
  if (owner.kind === 'local') {
    return local
  }
  if (owner.kind === 'remote') {
    return addNotSetUpPlaceholders(local, adoptRemoteRateLimits(owner.rateLimits), owner.ownerLabel)
  }
  // Why: nothing of the viewer's (numbers or setup flags) may stand in for the remote host.
  if (owner.kind === 'remote-pending') {
    return createEmptyRateLimitState(
      mapProviders((key) => createPendingProviderSnapshot(USAGE_PROVIDER_IDS[key]))
    )
  }
  const message = describeUnverifiableOwner(owner.ownerLabel, owner.reason, t)
  const base = owner.lastKnown ? adoptRemoteRateLimits(owner.lastKnown) : null
  const stamp = (key: UsageProviderKey): ProviderRateLimits =>
    ownerPlaceholderSnapshot(key, message, { unverifiableOwner: true })
  if (!base) {
    return createEmptyRateLimitState(
      mapProviders((key) => (ACCOUNT_OWNED_PROVIDERS.has(key) ? stamp(key) : null))
    )
  }
  return {
    ...base,
    ...mapDisplayedProviders((key) => {
      const provider = base[key]
      // Preserve absent slots, but end loading for real fetching slots when contact is lost.
      if (
        !provider ||
        (provider.status !== 'fetching' &&
          !isProviderConfigured(provider) &&
          !hasUsageData(provider))
      ) {
        return provider
      }
      return stamp(key)
    })
  }
}
