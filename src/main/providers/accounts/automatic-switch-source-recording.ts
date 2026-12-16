import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import {
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { agyCooldownKey, type AgyQuotaGroup } from '../../antigravity/agy-quota-group'
import {
  applyManagedCooldownUpdates,
  createProviderRecoveryCheck,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../shared/settings/account-fallback-cooldowns'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { isEligibleSwitchChain } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
export { isEligibleSwitchChain }
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import { isProvenChargeCut, type AutomaticAccountSwitchCut } from './automatic-switch-adapter'
import type { AccountSwitchSettings } from './automatic-switch-reason'

const EMPTY_PAUSED: ReadonlySet<string> = new Set()

/** Resolves a verified cooldown key for a Claude/Codex cut independently of current selection. */
export function resolveManagedCutSourceKey(
  provider: OrderedAccountProvider,
  cut: AutomaticAccountSwitchCut,
  accounts: readonly (ClaudeManagedAccount | CodexManagedAccount)[]
): string | undefined {
  const hostAccounts = accounts.filter(
    (account) => switchDestinationBlock(account, EMPTY_PAUSED) !== 'other-runtime'
  )
  const proof = cut.sourceProof
  if (proof?.kind === 'unknown') {
    return undefined
  }
  if (proof?.kind === 'system') {
    return HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
  }
  if (proof?.kind === 'managed') {
    return hostAccounts.some((a) => a.id === proof.accountId) ? proof.accountId : undefined
  }
  if (proof?.kind === 'legacy') {
    // Only a unique, unambiguous managed home in the complete host roster proves a legacy charge.
    if (cut.record?.launchedAccount === undefined && cut.cut.launchAccount === undefined) {
      return undefined
    }
    if (!isLegacyAgentSessionAccountHome(cut.home)) {
      return undefined
    }
    const homePath = normalizeRuntimePathForComparison(cut.home.path)
    const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
    const owners = hostAccounts.filter((a) => {
      const managedHome = 'managedHomePath' in a ? a.managedHomePath : router?.accountHome(a.id)
      return (
        typeof managedHome === 'string' &&
        managedHome.trim().length > 0 &&
        normalizeRuntimePathForComparison(managedHome) === homePath
      )
    })
    return owners.length === 1 ? owners[0].id : undefined
  }
  // Terminal cuts without sourceProof: require explicit verified launchedAccountId.
  return cut.launchedAccountId && hostAccounts.some((a) => a.id === cut.launchedAccountId)
    ? cut.launchedAccountId
    : undefined
}

/** Records valid source cooldowns idempotently without consuming handled IDs; returns updated settings. */
export async function recordManagedSourceCooldowns<T extends AutomaticAccountSwitchSettings>(
  provider: OrderedAccountProvider,
  cuts: readonly AutomaticAccountSwitchCut[],
  after: number,
  now: number,
  accounts: readonly (ClaudeManagedAccount | CodexManagedAccount)[],
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  deps: {
    settings: () => T
    saveState: (patch: AccountSwitchStatePatch) => void
    rateLimits?: Pick<RateLimitService, 'cachedAccountUsage'> | null
    skipHome?: (homePath: string) => Promise<boolean>
    hasRecoveredAfter?: (key: string, since: number) => boolean
  }
): Promise<T> {
  let hasRecovered: ((key: string, since: number) => boolean) | undefined
  const explicitUpdates: Record<string, number> = {}
  const guessedUpdates: Record<string, number> = {}
  const skippedHomes = new Map<string, boolean>()
  for (const entry of cuts) {
    if (
      entry.onward ||
      !isEligibleSwitchChain(entry.cut.chain) ||
      entry.cut.turnEndedAt <= after ||
      entry.cut.turnEndedAt > now ||
      !isCurrent(entry)
    ) {
      continue
    }
    if (deps.skipHome && isLegacyAgentSessionAccountHome(entry.home)) {
      const cached = skippedHomes.get(entry.home.path)
      const skip = cached ?? (await deps.skipHome(entry.home.path))
      skippedHomes.set(entry.home.path, skip)
      if (skip) {
        continue
      }
    }
    const key = resolveManagedCutSourceKey(provider, entry, accounts)
    if (!key) {
      continue
    }
    const until = cutCooldownResetAt(entry.cut, now)
    if (!Number.isFinite(until) || until <= now) {
      continue
    }
    if (entry.cut.resetsAt !== undefined) {
      if (until > (explicitUpdates[key] ?? 0)) {
        explicitUpdates[key] = until
      }
    } else {
      hasRecovered ??= createProviderRecoveryCheck(
        provider,
        deps.rateLimits?.cachedAccountUsage(provider, true),
        deps.hasRecoveredAfter
      )
      if (
        !hasRecovered(key, until - DEFAULT_ACCOUNT_COOLDOWN_MS) &&
        until > (guessedUpdates[key] ?? 0)
      ) {
        guessedUpdates[key] = until
      }
    }
  }
  // Awaiting skipHome above can interleave with a recovery on another chat:
  // re-check with a fresh predicate so a recovered guess is not reinstalled
  // over the recovery clear. Explicit provider resets are never dropped here.
  if (Object.keys(guessedUpdates).length > 0) {
    const refreshed = createProviderRecoveryCheck(
      provider,
      deps.rateLimits?.cachedAccountUsage(provider, true),
      deps.hasRecoveredAfter
    )
    for (const [key, until] of Object.entries(guessedUpdates)) {
      if (!(key in explicitUpdates) && refreshed(key, until - DEFAULT_ACCOUNT_COOLDOWN_MS)) {
        delete guessedUpdates[key]
      }
    }
  }
  const patch = applyManagedCooldownUpdates(
    deps.settings(),
    provider,
    explicitUpdates,
    guessedUpdates,
    now
  )
  if (patch) {
    deps.saveState(patch)
  }
  return deps.settings()
}

/** Records valid Antigravity source cooldowns idempotently after vault snapshot and host home checks. */
export function recordAgySourceCooldowns<T extends AutomaticAccountSwitchSettings>(
  cuts: readonly {
    trigger: AutomaticAccountSwitchCut
    source: string
    group: AgyQuotaGroup
  }[],
  after: number,
  now: number,
  accountIds: ReadonlySet<string>,
  hostHome: AgentSessionAccountHome,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  deps: {
    settings: () => T
    saveState: (patch: AccountSwitchStatePatch) => void
  }
): T {
  const existing = deps.settings().accountCooldowns?.antigravity
  const updates: Record<string, number> = {}
  for (const { trigger, source, group } of cuts) {
    if (
      trigger.onward ||
      trigger.cut.switchOnly ||
      !isProvenChargeCut(trigger) ||
      trigger.cut.chain !== 0 ||
      trigger.cut.turnEndedAt <= after ||
      trigger.cut.turnEndedAt > now ||
      !accountIds.has(source) ||
      !sameAccountHome(trigger.home, hostHome) ||
      !isCurrent(trigger)
    ) {
      continue
    }
    const key = agyCooldownKey(source, group)
    const until = cutCooldownResetAt(trigger.cut, now)
    if (Number.isFinite(until) && until > Math.max(now, existing?.[key] ?? 0, updates[key] ?? 0)) {
      updates[key] = until
    }
  }
  if (Object.keys(updates).length > 0) {
    const { accountCooldowns } = nextAutomaticAccountSwitchState(
      deps.settings(),
      'antigravity',
      undefined,
      0,
      [],
      now,
      updates
    )
    deps.saveState({ accountCooldowns })
  }
  return deps.settings()
}

/** Prunes removed saved account cooldown marks while preserving shared system keys. */
export function pruneProviderCooldownMarks(
  cooldowns: Readonly<Record<string, number>> | undefined,
  provider: AutomaticAccountSwitchProvider,
  removedIds: ReadonlySet<string>
): Record<string, number> | undefined {
  if (!cooldowns || removedIds.size === 0) {
    return undefined
  }
  const systemKey =
    provider === 'claude' || provider === 'codex'
      ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
      : undefined
  let changed = false
  const next: Record<string, number> = {}
  for (const [key, until] of Object.entries(cooldowns)) {
    if (key !== systemKey && removedIds.has(key)) {
      changed = true
      continue
    }
    next[key] = until
  }
  return changed ? next : undefined
}

/** Deletes the three exact cooldown keys for a removed host Antigravity account. */
export function pruneRemovedAgyCooldownsOnStore(
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  target: { runtime: string },
  accountId: string
): void {
  if (target.runtime !== 'host') {
    return
  }
  const store = runtime.requireStore?.()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeStore persists host-owned AutomaticAccountSwitchSettings fields alongside GlobalSettings.
  const settings = store?.getSettings() as AccountSwitchSettings | undefined
  const existing = settings?.accountCooldowns
  const pruned = pruneProviderCooldownMarks(
    existing?.antigravity,
    'antigravity',
    new Set([
      agyCooldownKey(accountId, 'gemini'),
      agyCooldownKey(accountId, '3p'),
      agyCooldownKey(accountId, 'all')
    ])
  )
  if (store && pruned) {
    store.updateSettings?.({
      accountCooldowns: { ...existing, antigravity: pruned }
    })
  }
}

export function nextManagedSwitchState(
  before: AccountSwitchSettings,
  provider: OrderedAccountProvider,
  sourceKey: string | undefined,
  resetAt: number,
  handledIds: readonly string[],
  at: number,
  guessed: boolean
) {
  const handled = nextAutomaticAccountSwitchState(before, provider, undefined, 0, handledIds, at)
  const updates = sourceKey !== undefined ? { [sourceKey]: resetAt } : {}
  const cd = applyManagedCooldownUpdates(
    before,
    provider,
    guessed ? {} : updates,
    guessed ? updates : {},
    at,
    true
  )!
  return { automaticAccountSwitchHandledCuts: handled.automaticAccountSwitchHandledCuts, ...cd }
}
