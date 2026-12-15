import { agentSessionAccountHomePath } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { automaticAccountSwitchAfter } from '../../../../shared/settings/host-owned-settings'
import { cooldownHolds } from '../../../../shared/settings/account-fallback-cooldowns'
import { noteTurnSucceededOnAccount } from './account-recovery-turn-feed'
import {
  continuesAfterUsageLimit,
  lowerSwitchFloorForCut
} from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { agyCooldownKey, agyQuotaGroup } from '../../../antigravity/agy-quota-group'
import { agyUsageLimitAccounts } from '../../../antigravity/agy-usage-limit-accounts'
import { restartIdleAgyChats } from '../../rpc/methods/accounts/antigravity-chat-backend'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'

type AccountUsageReader = NonNullable<
  NonNullable<StructuredAgentSessionHostDeps['usageLimitAutoContinue']>['accountUsage']
>

/** Orca's managed account behind a reading; a different login in the same home changes it. Null
 *  for System Default, where nothing on main names the login a reading saw. */
function readingIdentity(
  provider: 'claude' | 'codex',
  reading: { home: string; provenance: string },
  settings: Partial<Pick<GlobalSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>>
): string | null {
  if (provider === 'claude') {
    const id = /^profile:([^:]+)$/.exec(reading.provenance)?.[1]
    const account = (settings.claudeManagedAccounts ?? []).find((candidate) => candidate.id === id)
    return account ? JSON.stringify([account.id, account.email, account.organizationUuid]) : null
  }
  const home = normalizeRuntimePathForComparison(reading.home)
  const account = (settings.codexManagedAccounts ?? []).find(
    (candidate) =>
      (candidate.managedHomeRuntime ?? 'host') === 'host' &&
      normalizeRuntimePathForComparison(candidate.managedHomePath) === home
  )
  return account ? JSON.stringify([account.id, account.email, account.providerAccountId]) : null
}

/** One comparable spelling per folder: `~`, dot segments and symlinks (`/var` → `/private/var`)
 *  name the same home. Comparison only; credential reads keep the raw spelling. Read afresh on
 *  each call, which the sweep makes once per account per pass, so a retargeted link is followed. */
async function canonicalHome(raw: string): Promise<string> {
  const expanded = /^~(?=$|[\\/])/.test(raw) ? join(homedir(), raw.slice(1)) : raw
  const absolute = resolve(expanded)
  return normalizeRuntimePathForComparison((await realpath(absolute).catch(() => null)) ?? absolute)
}

type AccountSettings = Partial<
  Pick<
    GlobalSettings,
    | 'claudeManagedAccounts'
    | 'codexManagedAccounts'
    | 'nativeChatInheritShellEnvironment'
    | 'nativeChatShellEnvironmentVariables'
    | 'agentDefaultEnv'
    | 'httpProxyUrl'
    | 'httpProxyBypassRules'
  >
>

/** A source replaced, never mutated, when it changes; its identity is its version. */
type WitnessedSource =
  | AccountSettings
  | NonNullable<ReturnType<RateLimitService['usageReadingAccount']>>

export type UsageLimitAccountSourceDeps = {
  rateLimits: () => Pick<
    RateLimitService,
    'usageReadingAccount' | 'usageReading' | 'requestUsageReading'
  > | null
  /** Replaced, never mutated, on every write, so its identity names the settings it holds. */
  settings: () => AccountSettings
  /** The cached login-shell capture launches start from; never starts a shell. */
  shellEnvironment: () => Promise<NodeJS.ProcessEnv>
  /** Moves whenever that capture is replaced. */
  shellEnvironmentRevision: () => number
  /** The user's and the host account's Claude overlay, as a launch lays it over the base. */
  claudeLaunchEnv: (settings: AccountSettings) => Record<string, string>
  processEnvironment?: NodeJS.ProcessEnv
}

/** The account a chat would launch on and its polled usage, with a synchronous witness of every
 *  source that decides it: the settings snapshot, the cached shell capture, and the reading's
 *  source. An attribution counts only while the witness it was computed under still holds. */
export function usageLimitAccountSources(deps: UsageLimitAccountSourceDeps): {
  accountWitness: (provider: string) => string
  accountUsage: AccountUsageReader
} {
  const ids = new WeakMap<WitnessedSource, number>()
  let nextId = 0
  const idOf = (source: WitnessedSource | null | undefined): number => {
    if (!source) {
      return 0
    }
    let id = ids.get(source)
    if (id === undefined) {
      id = ++nextId
      ids.set(source, id)
    }
    return id
  }
  const readingSource = (provider: string) =>
    provider === 'claude' || provider === 'codex'
      ? deps.rateLimits()?.usageReadingAccount(provider)
      : null
  return {
    accountWitness: (provider) =>
      `${idOf(deps.settings())}:${deps.shellEnvironmentRevision()}:${idOf(readingSource(provider))}`,
    accountUsage: async (provider, accountHome) => {
      const path = agentSessionAccountHomePath(accountHome)
      const service = deps.rateLimits()
      if ((provider !== 'claude' && provider !== 'codex') || !path || !service) {
        return undefined
      }
      const settings = deps.settings()
      const reading = service.usageReadingAccount(provider)
      const home = await canonicalHome(path)
      if (provider === 'claude') {
        // Billing follows the env a launch computes now, through the launch's own composition.
        const environment = createStructuredAgentEnvironmentResolvers({
          prewarm: false,
          resolveEnvironment: deps.shellEnvironment,
          resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(settings),
          resolveAgentLaunchEnv: () => deps.claudeLaunchEnv(settings),
          ...(deps.processEnvironment ? { processEnvironment: deps.processEnvironment } : {})
        })
        const env = await environment.resolveAgentEnvironment('claude')
        if (CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => env[name]?.trim())) {
          return { scope: JSON.stringify([home, 'non-subscription']) }
        }
      }
      const scope = JSON.stringify([home, 'subscription'])
      if (!reading) {
        // No reading has said where it was taken yet (a headless start polls nothing on its own).
        return {
          scope,
          bootstrap: (notWithinMs) =>
            service.requestUsageReading(provider, notWithinMs === undefined ? {} : { notWithinMs })
        }
      }
      if ((await canonicalHome(reading.home)) !== home) {
        return { scope }
      }
      const identity = readingIdentity(provider, reading, settings)
      return {
        scope,
        account: {
          key: JSON.stringify([home, identity]),
          // Only while the reading still comes from the source this attribution saw.
          read: () =>
            service.usageReadingAccount(provider) === reading
              ? service.usageReading(provider)
              : null,
          refresh: (notWithinMs) =>
            service.requestUsageReading(provider, notWithinMs === undefined ? {} : { notWithinMs })
        }
      }
    }
  }
}
/** agy's saved accounts and sign-in methods share one home, so a hold reads which one starts now. */
export function withSavedAccounts(
  sources: ReturnType<typeof usageLimitAccountSources>,
  readAntigravityChatAuth: () => unknown
) {
  const { witness, ...accounts } = agyUsageLimitAccounts(readAntigravityChatAuth, {
    onDirectLoginChanged: () => restartIdleAgyChats({ runtime: 'host' })
  })
  return {
    ...sources,
    ...accounts,
    accountWitness: (provider: string) => sources.accountWitness(provider) + witness(provider)
  }
}

/** When automatic switching is on and every other switchable account for `provider` is cooling down,
 *  returns the earliest cooldown end (> now); otherwise undefined. */
export function earliestOtherCoolingDownAccountResetAt(
  provider: string,
  settings: Partial<AccountSwitchSettings>,
  now: number,
  rateLimits?: Pick<RateLimitService, 'cachedAccountUsage' | 'cachedAntigravityAccounts'> | null,
  model?: string,
  freshness?: { staleAt: number }
): number | undefined {
  if (settings.automaticAccountSwitching !== true) {
    return undefined
  }
  const minUntil = <T>(items: readonly T[], resetFor: (item: T) => number | undefined) => {
    let earliest = items.length ? Number.POSITIVE_INFINITY : 0
    for (const item of items) {
      const until = resetFor(item)
      if (until === undefined) {
        return undefined
      }
      earliest = Math.min(earliest, until)
    }
    return earliest > 0 && Number.isFinite(earliest) ? earliest : undefined
  }
  if (provider === 'claude' || provider === 'codex') {
    const activeId = hostSelectionId(provider, settings)
    const paused = readPausedAccountIds(settings, provider)
    const others = (
      (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
    ).filter((a) => a.id !== activeId && !switchDestinationBlock(a, paused))
    const cooldowns = settings.accountCooldowns?.[provider]
    const observations = rateLimits?.cachedAccountUsage(provider)
    return minUntil(others, (account) => {
      const cd = cooldowns?.[account.id]
      const reading =
        observations &&
        getObservedAccountUsage(observations, {
          accountId: account.id,
          runtime: 'host',
          wslDistro: null
        })
      let until = cooldownHolds(settings, provider, account.id, reading, now) ? cd : undefined
      const fresh = reading && now - reading.updatedAt <= STALE_THRESHOLD_MS
      // Like the picker: an older reading still counts until its spent window's known reset.
      if (reading && (fresh || reading.updatedAt >= account.lastAuthenticatedAt)) {
        if (fresh && freshness) {
          freshness.staleAt = Math.min(freshness.staleAt, reading.updatedAt + STALE_THRESHOLD_MS)
        }
        const spent = subscriptionSpentUntil(reading, undefined, now)
        if (typeof spent === 'number' && Number.isFinite(spent) && spent > now) {
          until = until === undefined ? spent : Math.max(until, spent)
        }
      }
      return until
    })
  }
  if (provider === 'antigravity') {
    const accounts = rateLimits?.cachedAntigravityAccounts()
    if (!accounts || accounts.length < 2) {
      return undefined
    }
    const paused = readPausedAccountIds(settings, 'antigravity')
    const others = accounts.filter(
      (a) => !(a.selected ?? a.active) && !switchDestinationBlock({ id: a.accountId }, paused)
    )
    const group = agyQuotaGroup(model)
    const cooldowns = settings.accountCooldowns?.antigravity
    return minUntil(others, (account) => {
      const groups =
        group === 'all' ? (['all', 'gemini', '3p'] as const) : (['all', group] as const)
      const until = groups.reduce((max, g) => {
        const v = cooldowns?.[agyCooldownKey(account.accountId, g)]
        return v !== undefined && Number.isFinite(v) && v > now ? Math.max(max, v) : max
      }, 0)
      return until > 0 ? until : undefined
    })
  }
  return undefined
}

export function usageLimitAutoContinueSwitchDeps(
  settings: () => Partial<AccountSwitchSettings>,
  rateLimits: () => Pick<
    RateLimitService,
    'cachedAccountUsage' | 'cachedAntigravityAccounts' | 'cachedUsageRevision'
  > | null,
  updateSettings?: (patch: Partial<GlobalSettings>) => void
) {
  const cache = new Map<
    string,
    { s: unknown; rl: unknown; rev: number; until: number; val?: number }
  >()
  return {
    isEnabled: () => continuesAfterUsageLimit(settings()),
    isAutomaticAccountSwitchingOn: () => settings().automaticAccountSwitching === true,
    noteTurnSucceeded: noteTurnSucceededOnAccount(settings, updateSettings),
    allowSwitchForCut: (provider: string | undefined, turnEndedAt?: number) => {
      const floors = provider
        ? lowerSwitchFloorForCut(provider, settings(), turnEndedAt)
        : undefined
      if (floors) {
        updateSettings?.({ automaticAccountSwitchFloors: floors })
      }
    },
    earliestSwitchResetAt: (
      record: { provider: string; options?: { model?: string } },
      now: number,
      at?: number
    ) => {
      const [s, p] = [settings(), record.provider]
      if (
        s.automaticAccountSwitching !== true ||
        (p !== 'claude' && p !== 'codex' && p !== 'antigravity') ||
        (at !== undefined && at <= automaticAccountSwitchAfter(s, p))
      ) {
        return undefined
      }
      const rl = rateLimits()
      const rev = rl?.cachedUsageRevision() ?? 0
      const key = p === 'antigravity' ? `antigravity:${agyQuotaGroup(record.options?.model)}` : p
      const hit = cache.get(key)
      if (hit && hit.s === s && hit.rl === rl && hit.rev === rev && now < hit.until) {
        return hit.val
      }
      const fresh = { staleAt: Number.POSITIVE_INFINITY }
      const val = earliestOtherCoolingDownAccountResetAt(
        p,
        s,
        now,
        rl,
        record.options?.model,
        fresh
      )
      cache.set(key, { s, rl, rev, until: Math.min(val ?? now + 10_000, fresh.staleAt), val })
      return val
    }
  }
}
