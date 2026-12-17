import { chatAccountPolicy } from '../../../shared/agent-accounts/native-chat-account-routing'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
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
import {
  sameAccountHome,
  usageLimitCutLaunch
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { agyCooldownKey, type AgyQuotaGroup } from '../../antigravity/agy-quota-group'
import {
  applyManagedCooldownUpdates,
  createProviderRecoveryCheck,
  DEFAULT_ACCOUNT_COOLDOWN_MS
} from '../../../shared/settings/account-fallback-cooldowns'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import * as chain from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
export const isEligibleSwitchChain = chain.isEligibleSwitchChain
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import { isProvenChargeCut, type AutomaticAccountSwitchCut } from './automatic-switch-adapter'
import type { AccountSwitchSettings } from './automatic-switch-reason'

const EMPTY_PAUSED: ReadonlySet<string> = new Set()
type RecS = AutomaticAccountSwitchSettings &
  Partial<Pick<AccountSwitchSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>>
type MA = ClaudeManagedAccount | CodexManagedAccount
const cxKey = (a: CodexManagedAccount) =>
  `${a.providerAccountId ?? ''}\0${a.workspaceAccountId ?? ''}\0${a.managedHomePath}`
const sameId = (a: MA, b: MA) =>
  'managedHomePath' in a && 'managedHomePath' in b
    ? cxKey(a) === cxKey(b)
    : !('managedHomePath' in a || 'managedHomePath' in b) &&
      (!a.organizationUuid || !b.organizationUuid || a.organizationUuid === b.organizationUuid)
export const sameAccountLogin = (a?: MA, b?: MA) =>
  Boolean(a && b && a.email.trim().toLowerCase() === b.email.trim().toLowerCase() && sameId(a, b))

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
    hasRecoveredAfter?: (key: string, since: number) => boolean
  }
): Promise<T> {
  const handled = readAutomaticAccountSwitchHandledCuts(deps.settings(), provider)
  const explicitUpdates: Record<string, number> = {}
  const guessedUpdates: Record<string, number> = {}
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
  const [cur, upd] = [deps.settings(), { explicit: explicitUpdates, guessed: guessedUpdates }]
  const roster = provider === 'claude' ? cur.claudeManagedAccounts : cur.codexManagedAccounts
  const [live, liveH] = [roster ?? accounts, readAutomaticAccountSwitchHandledCuts(cur, provider)]
  for (const [e, key, cid] of ready) {
    const sys = e.sourceProof?.kind === 'system' || key === HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    const [a0, a1] = sys ? [] : [accounts.find((a) => a.id === key), live.find((a) => a.id === key)]
    const ok =
      sameAccountLogin(a0, a1) && (a1?.lastAuthenticatedAt ?? Infinity) <= e.cut.turnEndedAt
    const m = live === accounts || resolveManagedCutSourceKey(provider, e, live) === key
    const valid = !readHandledSwitchRoot(liveH, cid).present && isCurrent(e) && (sys || (ok && m))
    const payer = valid ? codec.hostCooldownPayer(provider, key, sys) : undefined
    if (payer) {
      codec.mergeCooldownUpdates(upd, codec.cooldownUpdatesFromCut(provider, payer, e.cut, now))
    }
  }
  const guessedEntries = Object.entries(guessedUpdates)
  if (guessedEntries.length > 0) {
    const obs = deps.rateLimits?.cachedAccountUsage(provider, true)
    const recovered = createProviderRecoveryCheck(provider, obs, deps.hasRecoveredAfter)
    for (const [k, u] of guessedEntries) {
      if (recovered(k, u - DEFAULT_ACCOUNT_COOLDOWN_MS)) {
        delete guessedUpdates[k]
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
  const pOf = (id: string) => (id !== systemKey ? codec.hostCooldownPayer(provider, id) : undefined)
  return codec.prunePayerCooldowns(provider, cooldowns, [...removedIds].map(pOf))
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
    new Set([accountId])
  )
  if (store && pruned) {
    store.updateSettings?.({
      accountCooldowns: { ...existing, antigravity: pruned }
    })
  }
}

export function nextManagedSwitchState(
  before: AccountSwitchSettings,
  p: OrderedAccountProvider,
  cd: { explicit: Record<string, number>; guessed: Record<string, number> },
  handledIds: readonly string[],
  at: number
) {
  const h = nextAutomaticAccountSwitchState(before, p, undefined, 0, handledIds, at)
  return {
    automaticAccountSwitchHandledCuts: h.automaticAccountSwitchHandledCuts,
    ...applyManagedCooldownUpdates(before, p, cd.explicit, cd.guessed, at, true)!
  }
}

// A pooled chat consumes its source cooldown without rotating unrelated terminals or chats.
export function hostSwitchCuts(
  cuts: readonly AutomaticAccountSwitchCut[],
  settings: AccountSwitchSettings,
  provider: OrderedAccountProvider
) {
  return cuts.filter(
    ({ record, cut }) =>
      !record ||
      !isNativeLocalLocation(record.location) ||
      // The launch decides too, so a later routing edit can't hand this cut to the host.
      (!chatAccountPolicy(settings, provider, record.sessionId) &&
        !usageLimitCutLaunch(
          record.launchedAccount,
          cut.signedOut?.fence ?? cut.fence,
          cut.signedOut ? undefined : cut.launchAccount
        ).chatRouted)
  )
}
