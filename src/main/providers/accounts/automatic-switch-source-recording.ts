import { quotaSwitchEligible } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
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
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { agyCooldownKey, type AgyQuotaGroup } from '../../antigravity/agy-quota-group'
import { writeHostSwitchState } from './host-account-mutation-queue'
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
  const proof = cut.sourceProof
  if (proof?.kind === 'unknown') {
    return undefined
  }
  if (proof?.kind === 'system') {
    return HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
  }
  const hostAccounts = accounts.filter(
    (account) => switchDestinationBlock(account, EMPTY_PAUSED) !== 'other-runtime'
  )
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
    skipHome?: (homePath: string) => Promise<boolean>
  }
): Promise<T> {
  const existing = deps.settings().accountCooldowns?.[provider]
  const updates: Record<string, number> = {}
  const skippedHomes = new Map<string, boolean>()
  const byId = cuts.length ? new Map(accounts.map((a) => [a.id, a])) : undefined
  for (const entry of cuts) {
    if (
      entry.onward ||
      !quotaSwitchEligible(entry.cut, provider, accounts.length) ||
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
    const source =
      entry.sourceProof?.kind === 'managed' ? byId?.get(entry.sourceProof.accountId) : undefined
    if (entry.sourceProof?.kind === 'managed' && !source) {
      continue
    }
    const key = resolveManagedCutSourceKey(provider, entry, source ? [source] : accounts)
    if (!key) {
      continue
    }
    const until = cutCooldownResetAt(entry.cut, now)
    if (Number.isFinite(until) && until > Math.max(now, existing?.[key] ?? 0, updates[key] ?? 0)) {
      updates[key] = until
    }
  }
  if (Object.keys(updates).length > 0) {
    const { accountCooldowns } = nextAutomaticAccountSwitchState(
      deps.settings(),
      provider,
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
      !isProvenChargeCut(trigger) ||
      !quotaSwitchEligible(trigger.cut, 'antigravity') ||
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
  store: Pick<RuntimeStore, 'getSettings' | 'updateSettings'> | undefined,
  accountId: string
): void {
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
    writeHostSwitchState(store, {
      accountCooldowns: { ...existing, antigravity: pruned }
    })
  }
}
