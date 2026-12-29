import { isSameClaudeLogin } from '../../claude-accounts/sign-in/claude-state-login'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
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
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import {
  agyCooldownKey,
  agyRefusalPatch,
  type AgyQuotaGroup
} from '../../antigravity/accounts/agy-quota-group'
import {
  applyManagedCooldownUpdates,
  createProviderRecoveryCheck,
  recoveryTrackerKey,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../shared/settings/account-fallback-cooldowns'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import * as chain from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
export const isEligibleSwitchChain = chain.isEligibleSwitchChain
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import {
  agyQuotaLimit,
  isProvenChargeCut,
  cutMarks,
  renewals,
  type AutomaticAccountSwitchCut
} from './automatic-switch-adapter'
import type { AccountSwitchSettings } from './automatic-switch-reason'

const EMPTY_PAUSED: ReadonlySet<string> = new Set()
type RecS = AutomaticAccountSwitchSettings &
  Partial<Pick<AccountSwitchSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>>
type MA = ClaudeManagedAccount | CodexManagedAccount
const cxKey = (a: CodexManagedAccount) =>
  `${a.providerAccountId ?? ''}\0${a.workspaceAccountId ?? ''}\0${a.managedHomePath}`
export function sameAccountLogin(a?: MA, b?: MA): boolean {
  if (!a || !b) {
    return false
  }
  if ('managedHomePath' in a && 'managedHomePath' in b) {
    return cxKey(a) === cxKey(b) && a.email.trim().toLowerCase() === b.email.trim().toLowerCase()
  }
  return !('managedHomePath' in a || 'managedHomePath' in b) && isSameClaudeLogin(a, b)
}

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
export async function recordManagedSourceCooldowns<T extends RecS>(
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
    hasRecoveredAfter?: (key: string, since: number, now: number) => boolean
  }
): Promise<T> {
  const handled = readAutomaticAccountSwitchHandledCuts(deps.settings(), provider)
  const upd = codec.emptyCooldownUpdates()
  const skippedHomes = new Map<string, boolean>()
  const ready: [AutomaticAccountSwitchCut, string, string][] = []
  for (const entry of cuts) {
    const cutId = `${entry.id}:${chain.usageLimitContinueIdentity(entry.cut)}`
    if (
      entry.onward ||
      !isEligibleSwitchChain(entry.cut.chain) ||
      entry.cut.turnEndedAt <= after ||
      entry.cut.turnEndedAt > now ||
      readHandledSwitchRoot(handled, cutId).present ||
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
    ready.push([entry, key, cutId])
  }
  // Recheck synchronously after awaits so a concurrent turn completion cannot be overwritten.
  const cur = deps.settings()
  const roster = provider === 'claude' ? cur.claudeManagedAccounts : cur.codexManagedAccounts
  const [live, liveH] = [roster ?? accounts, readAutomaticAccountSwitchHandledCuts(cur, provider)]
  const renewed = renewals(liveH)
  for (const [e, key, cid] of ready) {
    const sys = e.sourceProof?.kind === 'system' || key === HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    const [a0, a1] = sys ? [] : [accounts.find((a) => a.id === key), live.find((a) => a.id === key)]
    const ok =
      sameAccountLogin(a0, a1) && (a1?.lastAuthenticatedAt ?? Infinity) <= e.cut.turnEndedAt
    const m = live === accounts || resolveManagedCutSourceKey(provider, e, live) === key
    const valid = !readHandledSwitchRoot(liveH, cid).present && isCurrent(e) && (sys || (ok && m))
    const payer = valid ? codec.hostCooldownPayer(provider, key, sys) : undefined
    if (payer) {
      codec.mergeCooldownUpdates(upd, cutMarks(provider, payer, e.cut, now, renewed))
    }
  }
  const guessedEntries = Object.entries(upd.guessed)
  if (guessedEntries.length > 0) {
    const obs = deps.rateLimits?.cachedAccountUsage(provider, true)
    const recovered = createProviderRecoveryCheck(provider, obs, now, deps.hasRecoveredAfter)
    for (const [k, u] of guessedEntries) {
      if (recovered(k, u - DEFAULT_ACCOUNT_COOLDOWN_MS)) {
        delete upd.guessed[k]
      }
    }
  }
  const patch = applyManagedCooldownUpdates(cur, provider, upd, now)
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
  const refusals: Record<string, number> = {}
  for (const { trigger, source, group } of cuts) {
    const limit = agyQuotaLimit(trigger)
    if (
      !limit ||
      !isProvenChargeCut(trigger) ||
      trigger.cut.chain !== 0 ||
      trigger.cut.turnEndedAt <= after ||
      limit.turnEndedAt > now ||
      !accountIds.has(source) ||
      !sameAccountHome(trigger.home, hostHome) ||
      !isCurrent(trigger)
    ) {
      continue
    }
    const key = agyCooldownKey(source, group)
    const until = cutCooldownResetAt(limit, now)
    if (until > now) {
      refusals[key] = Math.max(refusals[key] ?? 0, limit.turnEndedAt)
    }
    if (Number.isFinite(until) && until > Math.max(now, existing?.[key] ?? 0, updates[key] ?? 0)) {
      updates[key] = until
    }
  }
  const patch: AccountSwitchStatePatch = agyRefusalPatch(deps.settings(), refusals)
  if (Object.keys(updates).length > 0) {
    patch.accountCooldowns = nextAutomaticAccountSwitchState(
      deps.settings(),
      'antigravity',
      undefined,
      0,
      [],
      now,
      updates
    ).accountCooldowns
  }
  if (Object.keys(patch).length > 0) {
    deps.saveState(patch)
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
  const pOf = (id: string) => (id !== systemKey ? codec.hostCooldownPayer(provider, id) : undefined)
  return codec.prunePayerCooldowns(provider, cooldowns, [...removedIds].map(pOf))
}

/** Deletes the three exact cooldown keys for a removed host Antigravity account. */
export function pruneRemovedAgyCooldownsOnStore(
  runtime: { parts: { host: Pick<RuntimeHostPart, 'requireStore'> } },
  target: { runtime: string },
  accountId: string
): void {
  if (target.runtime !== 'host') {
    return
  }
  const store = runtime.parts.host.requireStore()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeStore persists host-owned AutomaticAccountSwitchSettings fields alongside GlobalSettings.
  const settings = store?.getSettings() as AccountSwitchSettings | undefined
  const patch: AccountSwitchStatePatch = {}
  for (const field of ['accountCooldowns', 'accountCooldownRefusedAt'] as const) {
    const existing = settings?.[field]
    const pruned = pruneProviderCooldownMarks(
      existing?.antigravity,
      'antigravity',
      new Set([accountId])
    )
    if (pruned) {
      patch[field] = { ...existing, antigravity: pruned }
    }
  }
  if (Object.keys(patch).length > 0) {
    store?.updateSettings?.(patch)
  }
}

export function nextManagedSwitchState(
  before: AccountSwitchSettings,
  p: OrderedAccountProvider,
  cd: codec.CooldownUpdates,
  handledIds: readonly string[],
  at: number,
  renewed: readonly string[] = [],
  refilled = false
) {
  const marks = applyManagedCooldownUpdates(before, p, cd, at, true)!
  const ids = renewed.flatMap((key) => {
    delete marks.accountCooldowns[p]![key]
    delete marks.accountFallbackCooldowns[p]![key]
    const until = before.accountCooldowns![p]![key]
    // A cleared guess cannot invalidate a provider-dated refusal in another chat. A refill ends both.
    if (!refilled && before.accountFallbackCooldowns?.[p]?.[key] === until) {
      return []
    }
    return `renewed:${at}:${recoveryTrackerKey(p, key)}:${until}`
  })
  const h = nextAutomaticAccountSwitchState(before, p, undefined, 0, [...handledIds, ...ids], at)
  return { automaticAccountSwitchHandledCuts: h.automaticAccountSwitchHandledCuts, ...marks }
}
