import { agentSessionAccountHomePath } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import * as demandEval from '../../../../shared/agent-accounts/next-account-in-order'
import * as cdCodec from '../../../../shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../../shared/agent-usage/rate-limits/usage-sign-out'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { automaticAccountSwitchAfter } from '../../../../shared/settings/host-owned-settings'
import { effectiveProviderCooldowns } from '../../../../shared/settings/account-fallback-cooldowns'
import {
  createAccountRecoveryDeps,
  type AccountRecoveryOptions
} from './account-recovery-turn-feed'
import {
  continuesAfterUsageLimit,
  lowerSwitchFloorForCut
} from '../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import {
  CLAUDE_NON_SUBSCRIPTION_ENV,
  isNonSubscriptionEnvInUse
} from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { agyUsageLimitAccounts } from '../../../antigravity/accounts/agy-usage-limit-accounts'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { isAntigravityHostAccountHome } from '../../../antigravity/acp/antigravity-host-acp'
import { savedChatAuthOverridesAgyHost } from '../../../antigravity/chat/antigravity-chat-route'
import {
  agyDirectLoginBootId,
  agyDirectLoginRevision,
  matchesCurrentAgyDirectLoginRevision,
  parseAgyDirectLoginRevisionFromProvenance
} from '../../../antigravity/login/agy-direct-login-revision'
import { restartIdleAgyChats } from '../../rpc/methods/accounts/antigravity-chat-backend'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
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
    | 'antigravityChatAuth'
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
  /** Override for the active host Antigravity saved-account selection in tests. */
  antigravitySelection?: () => string | null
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
    provider === 'claude' || provider === 'codex' || provider === 'antigravity'
      ? deps.rateLimits()?.usageReadingAccount(provider)
      : null
  const antigravitySelection = deps.antigravitySelection ?? (() => AGY_HOST_SELECTION.target())
  return {
    accountWitness: (provider) =>
      `${idOf(deps.settings())}:${deps.shellEnvironmentRevision()}:${idOf(readingSource(provider))}`,
    accountUsage: async (provider, accountHome) => {
      const path = agentSessionAccountHomePath(accountHome)
      const service = deps.rateLimits()
      if (
        (provider !== 'claude' && provider !== 'codex' && provider !== 'antigravity') ||
        !path ||
        !service
      ) {
        return undefined
      }
      const settings = deps.settings()
      const home = await canonicalHome(path)
      if (provider === 'antigravity') {
        if (!isAntigravityHostAccountHome(accountHome)) {
          return undefined
        }
        if (savedChatAuthOverridesAgyHost(settings.antigravityChatAuth)) {
          return { scope: JSON.stringify([home, 'non-subscription']), nonSubscription: true }
        }
        const scope = JSON.stringify([home, 'subscription'])
        const selected = antigravitySelection()
        if (selected === null) {
          return { scope }
        }
        const reading = service.usageReadingAccount('antigravity')
        if (!reading) {
          return {
            scope,
            bootstrap: (notWithinMs) =>
              service.requestUsageReading(
                'antigravity',
                notWithinMs === undefined ? {} : { notWithinMs }
              )
          }
        }
        const matchesSelected = (limits: ProviderRateLimits | null | undefined): boolean => {
          const accountId = limits?.usageMetadata?.account?.id ?? null
          if (selected !== '') {
            return accountId === selected
          }
          if (accountId !== null) {
            return false
          }
          const provenance =
            parseAgyDirectLoginRevisionFromProvenance(limits?.usageMetadata?.authProvenance) !==
            null
              ? limits?.usageMetadata?.authProvenance
              : reading.provenance
          return matchesCurrentAgyDirectLoginRevision(provenance)
        }
        if (!matchesSelected(service.usageReading('antigravity'))) {
          return { scope }
        }
        const key =
          selected !== ''
            ? JSON.stringify([home, selected])
            : JSON.stringify([home, 'direct', agyDirectLoginBootId(), agyDirectLoginRevision()])
        return {
          scope,
          account: {
            key,
            read: () => {
              if (service.usageReadingAccount('antigravity') !== reading) {
                return null
              }
              const current = service.usageReading('antigravity')
              return matchesSelected(current) ? current : null
            },
            refresh: (notWithinMs) =>
              service.requestUsageReading(
                'antigravity',
                notWithinMs === undefined ? {} : { notWithinMs }
              )
          }
        }
      }
      const reading = service.usageReadingAccount(provider)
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
        if (
          CLAUDE_NON_SUBSCRIPTION_ENV.some((name) => isNonSubscriptionEnvInUse(name, env[name]))
        ) {
          return { scope: JSON.stringify([home, 'non-subscription']), nonSubscription: true }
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
          redeemedAt: reading.redeemedAt,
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

type SwitchRateLimits = Pick<
  RateLimitService,
  'cachedAccountUsage' | 'cachedAntigravityAccounts' | 'cachedUsageRevision'
>
const isSwitchProvider = (p: string): p is 'claude' | 'codex' | 'antigravity' =>
  p === 'claude' || p === 'codex' || p === 'antigravity'
export function earliestOtherCoolingDownAccountResetAt(
  p: string,
  s: Partial<AccountSwitchSettings>,
  now: number,
  rl?:
    | (Pick<SwitchRateLimits, 'cachedAccountUsage' | 'cachedAntigravityAccounts'> &
        Partial<Pick<SwitchRateLimits, 'cachedUsageRevision'>>)
    | null,
  model?: string,
  freshness?: { staleAt: number },
  sourceId?: string | null
): number | undefined {
  if (s.automaticAccountSwitching !== true || !isSwitchProvider(p)) {
    return undefined
  }
  const paused = readPausedAccountIds(s, p)
  const demand = demandEval.deriveAccountQuotaDemand({ provider: p, model })
  const rev = rl?.cachedUsageRevision?.()
  const obs = p === 'antigravity' ? undefined : rl?.cachedAccountUsage(p, true)
  const eff = effectiveProviderCooldowns(
    s,
    p,
    rl,
    now,
    rl ? { service: rl, revision: rev, observations: obs } : undefined
  )
  const cd = cdCodec.indexProviderCooldowns(p, eff)
  type RLArg = Parameters<typeof demandEval.evaluatePayerDemand>[1]
  const check = (id: string, r: RLArg, auth?: { lastAuthenticatedAt: number }) => {
    const payers = [cdCodec.hostCooldownPayer(p, id)]
    const o = { payers, cd, staleMs: STALE_THRESHOLD_MS, retainStale: p !== 'antigravity', auth }
    const v = demandEval.evaluatePayerDemand(demand, r, now, o)
    if (freshness && v.freshUntil !== undefined) {
      freshness.staleAt = Math.min(freshness.staleAt, v.freshUntil - 1)
    }
    return v
  }
  if (p === 'antigravity') {
    const agy = rl?.cachedAntigravityAccounts() ?? []
    const c = (id: string) => cdCodec.canonicalCooldownPayerId(p, id)
    const sc = typeof sourceId === 'string' ? c(sourceId) : sourceId
    const isSrc = (a: (typeof agy)[number]) =>
      sourceId !== undefined ? c(a.accountId) === sc : Boolean(a.selected ?? a.active)
    const ok = (a: (typeof agy)[number]) => !isSrc(a) && !paused.has(a.accountId)
    const vs = agy.length > 1 ? agy.filter(ok).map((a) => check(a.accountId, a.rateLimits)) : []
    return demandEval.earliestViablePayerResetAt(vs, now)
  }
  const activeId = sourceId !== undefined ? sourceId : hostSelectionId(p, s)
  const roster = (p === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts) ?? []
  const vs = roster.flatMap((a) => {
    if (a.id === activeId || switchDestinationBlock(a, paused)) {
      return []
    }
    const r =
      obs && getObservedAccountUsage(obs, { accountId: a.id, runtime: 'host', wslDistro: null })
    const out = Math.max(a.signedOutAt ?? -Infinity, (r && usageSignedOutAt(r)) ?? -Infinity)
    return out >= a.lastAuthenticatedAt ? [] : [check(a.id, r, a)]
  })
  return demandEval.earliestViablePayerResetAt(vs, now)
}

export function usageLimitAutoContinueSwitchDeps(
  settings: () => Partial<AccountSwitchSettings>,
  rateLimits: () => (SwitchRateLimits & Partial<Pick<RateLimitService, 'onUsageRevision'>>) | null,
  updateSettings?: (patch: Partial<GlobalSettings>) => void,
  recovery?: AccountRecoveryOptions
) {
  type CE = { s: unknown; rl: unknown; rev: number; until: number; val?: number }
  const cache = new Map<string, CE>()
  return {
    isEnabled: () => continuesAfterUsageLimit(settings()),
    manualSwitchAt: (provider: string) =>
      isSwitchProvider(provider) ? (settings().automaticAccountSwitchFloors?.[provider] ?? 0) : 0,
    followsPickedAccount: (provider: string) => {
      const s = settings()
      if (s.automaticAccountSwitching !== true || (provider !== 'claude' && provider !== 'codex')) {
        return false
      }
      const picked = hostSelectionId(provider, s)
      const accounts =
        (provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts) ?? []
      return accounts.some(
        (a) =>
          a.id === picked &&
          (a.signedOutAt ?? -Infinity) < a.lastAuthenticatedAt &&
          !switchDestinationBlock(a, readPausedAccountIds(s, provider))
      )
    },
    isAutomaticAccountSwitchingOn: () => settings().automaticAccountSwitching === true,
    ...createAccountRecoveryDeps(settings, rateLimits, updateSettings, recovery),
    allowSwitchForCut: (provider: string | undefined, turnEndedAt?: number) => {
      const floors = provider
        ? lowerSwitchFloorForCut(provider, settings(), turnEndedAt)
        : undefined
      if (floors) {
        updateSettings?.({ automaticAccountSwitchFloors: floors })
      }
    },
    earliestSwitchResetAt: (
      rec: { provider: string; options?: { model?: string } } & {
        location?: { executionHostId?: string; wslDistro?: string | null }
        launchedAccount?: { accountId?: string | null }
      },
      now: number,
      at?: number
    ) => {
      const [s, p] = [settings(), rec.provider]
      if (s.automaticAccountSwitching !== true || !isSwitchProvider(p)) {
        return undefined
      }
      if (at !== undefined && at <= automaticAccountSwitchAfter(s, p)) {
        return undefined
      }
      const [rl, m, srcId] = [rateLimits(), rec.options?.model, rec.launchedAccount?.accountId]
      const rev = rl?.cachedUsageRevision() ?? 0
      const rawSrc = srcId ?? (p === 'antigravity' ? '' : (hostSelectionId(p, s) ?? ''))
      const src = rawSrc ? cdCodec.canonicalCooldownPayerId(p, rawSrc) : ''
      const d = demandEval.deriveAccountQuotaDemand({ provider: p, model: m })
      const key = `${rec.location?.executionHostId ?? 'local'}:${rec.location?.wslDistro ?? 'host'}|${src}|${d.provider}:${d.scope}`
      const hit = cache.get(key)
      if (hit && hit.s === s && hit.rl === rl && hit.rev === rev && now < hit.until) {
        return hit.val
      }
      const fresh = { staleAt: Number.POSITIVE_INFINITY }
      const val = earliestOtherCoolingDownAccountResetAt(p, s, now, rl, m, fresh, srcId)
      if (cache.size >= 64) {
        cache.clear()
      }
      cache.set(key, { s, rl, rev, until: Math.min(val ?? now + 10_000, fresh.staleAt), val })
      return val
    }
  }
}
