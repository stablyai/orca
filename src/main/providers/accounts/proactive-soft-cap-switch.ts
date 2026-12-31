import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import {
  deriveAccountQuotaDemand,
  hasCrossedSoftUsageCap
} from '#shared/agent-accounts/next-account-in-order'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import {
  readAccountSoftUsageCap,
  type SoftUsageCapProvider
} from '#shared/settings/soft-usage-caps'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { hasClaudeNonSubscriptionSettingsEnv, initialSwitchStop } from './account-recovery-history'
import { MANAGED_ACCOUNT_LANES } from './automatic-switch-adapter'
import { automaticHostPick } from './host-account-mutation-queue'
import { manualSoftCapOverrides, type ManualSoftCapOverrideStore } from './manual-soft-cap-override'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { createManagedRollbackRecorder } from './automatic-switch-onward-cuts'
import {
  otherHostAccountsSkipReason,
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import type { AccountSwitchStatePatch } from './automatic-account-switch'
import {
  latestAccountReading,
  resolveNextHostAccount,
  type NextHostAccountResolution
} from './next-account-resolution'
import { claudeRecoveryLogin } from './next-account-sign-in'
import { logNoAccountOnce } from './next-account-skip-log'

const SKIP_DEDUPE_MS = 60_000
const REREAD_WAIT_MS = 10_000

export type ProactiveSoftCapProvider = SoftUsageCapProvider

type ProactiveSoftCapSwitchResult =
  | { outcome: 'disabled' }
  | { outcome: 'busy' }
  | { outcome: 'deferred-streaming' }
  | { outcome: 'no-cap' }
  | { outcome: 'no-reading' }
  | { outcome: 'before-floor' }
  | { outcome: 'under-cap' }
  | { outcome: 'external-login' }
  | { outcome: 'skipped'; reason: AutomaticAccountSwitchSkipReason }
  | { outcome: 'switched'; fromId: string; toId: string; toLabel: string }
  | { outcome: 'superseded' }

type ProactiveRateLimits = Pick<RateLimitService, 'cachedAccountUsage'> &
  Partial<Pick<RateLimitService, 'cachedUsageRevision' | 'readOtherAccounts'>>

type ProactiveSoftCapSwitchDeps = {
  settings: () => AccountSwitchSettings
  saveState: (patch: AccountSwitchStatePatch) => void
  rateLimits: () => ProactiveRateLimits | null
  launchEnv: (provider: OrderedAccountProvider) => NodeJS.ProcessEnv
  hostLaunchHome: (provider: OrderedAccountProvider) => Promise<AgentSessionAccountHome | null>
  canPrepare: (provider: OrderedAccountProvider) => boolean
  hasActiveStreamingTurn?: (provider: OrderedAccountProvider) => boolean
  select: (
    provider: OrderedAccountProvider,
    id: string,
    beforeCommit: (stillIdle: () => boolean) => void
  ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
  checkAntigravity?: () => Promise<ProactiveSoftCapSwitchResult>
  manualOverrides?: ManualSoftCapOverrideStore
  now?: () => number
}

type SkipCacheEntry = {
  key: string
  until: number
  reason: AutomaticAccountSwitchSkipReason
}

type ReadyProactiveSwitchContext = {
  settings: AccountSwitchSettings
  launchEnv: NodeJS.ProcessEnv
  rateLimits: ProactiveRateLimits | null
  activeId: string
  covered: boolean
  launchPath: string
  dedupeKey: string
  deadlineAt: number
  nowFn: () => number
  superseded: Error
}

function buildDedupeKey(
  provider: OrderedAccountProvider,
  settings: AccountSwitchSettings,
  activeId: string,
  after: number,
  usageRevision: number
): string {
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const accountIds = (lane.accounts(settings) ?? []).map((account) => account.id)
  return JSON.stringify([
    activeId,
    after,
    settings.softUsageCaps?.[provider] ?? null,
    settings.pausedAccounts?.[provider] ?? null,
    settings.providerAccountOrder?.[provider] ?? null,
    accountIds,
    usageRevision
  ])
}

async function resolveActiveLaunchHome(
  provider: OrderedAccountProvider,
  deps: ProactiveSoftCapSwitchDeps,
  deadlineAt: number,
  nowFn: () => number
): Promise<string | null> {
  const timed = await withTimeoutResult(
    Promise.resolve(deps.hostLaunchHome(provider)),
    Math.max(1, deadlineAt - nowFn())
  )
  if (!timed.ok || !timed.value || !isLegacyAgentSessionAccountHome(timed.value)) {
    return null
  }
  return timed.value.path
}

function checkStaticPreconditions(
  provider: OrderedAccountProvider,
  deps: ProactiveSoftCapSwitchDeps,
  settings: AccountSwitchSettings,
  launchEnv: NodeJS.ProcessEnv
): ProactiveSoftCapSwitchResult | null {
  if (!isAutomaticSwitchingOn(settings, provider)) {
    return { outcome: 'disabled' }
  }
  if (!deps.canPrepare(provider)) {
    return { outcome: 'busy' }
  }
  if (initialSwitchStop(provider, launchEnv, false) === 'external_login') {
    return { outcome: 'external-login' }
  }
  if (deps.hasActiveStreamingTurn?.(provider) === true) {
    return { outcome: 'deferred-streaming' }
  }
  return null
}

async function prepareProactiveSwitchContext(
  provider: OrderedAccountProvider,
  deps: ProactiveSoftCapSwitchDeps,
  skipCache: Map<OrderedAccountProvider, SkipCacheEntry>
): Promise<{ ready: ReadyProactiveSwitchContext } | { result: ProactiveSoftCapSwitchResult }> {
  const nowFn = deps.now ?? Date.now
  const now = nowFn()
  const settings = deps.settings()
  const launchEnv = deps.launchEnv(provider)
  const blocked = checkStaticPreconditions(provider, deps, settings, launchEnv)
  if (blocked) {
    return { result: blocked }
  }
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const activeId = lane.hostId(settings)
  const accounts = lane.accounts(settings) ?? []
  const active = activeId ? accounts.find((account) => account.id === activeId) : undefined
  const softCap =
    activeId && active ? readAccountSoftUsageCap(settings, provider, activeId) : undefined
  if (!activeId || !active || !softCap) {
    return { result: { outcome: 'no-cap' } }
  }
  const after = automaticAccountSwitchAfter(settings, provider)
  const rateLimits = deps.rateLimits()
  const dedupeKey = buildDedupeKey(
    provider,
    settings,
    activeId,
    after,
    rateLimits?.cachedUsageRevision?.() ?? 0
  )
  const cachedSkip = skipCache.get(provider)
  if (cachedSkip && cachedSkip.key === dedupeKey && now < cachedSkip.until) {
    return { result: { outcome: 'skipped', reason: cachedSkip.reason } }
  }
  const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
  const superseded = new Error('Proactive soft-cap switch superseded')
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const covered =
    router && !('managedHomePath' in active)
      ? (
          await boundedSwitchAwait(
            claudeRecoveryLogin(router, launchEnv)(active),
            deadlineAt,
            nowFn,
            superseded
          )
        ).covered
      : false
  const reading = latestAccountReading(
    rateLimits?.cachedAccountUsage(provider, true),
    covered ? null : activeId
  )
  if (!reading || reading.status !== 'ok') {
    return { result: { outcome: 'no-reading' } }
  }
  const demand = deriveAccountQuotaDemand({ provider })
  const manual = (deps.manualOverrides ?? manualSoftCapOverrides).resolve({
    provider,
    accountId: activeId,
    floor: after,
    isManualPick: automaticHostPick(provider, settings) !== activeId,
    cap: softCap,
    reading,
    now,
    demand
  })
  if (manual.beforeFloor) {
    return { result: { outcome: 'before-floor' } }
  }
  if (
    !hasCrossedSoftUsageCap(reading, softCap, now, {
      staleMs: STALE_THRESHOLD_MS,
      auth: active,
      demand,
      suppressedSoftCapWindows: manual.suppressedSoftCapWindows
    })
  ) {
    skipCache.delete(provider)
    return { result: { outcome: 'under-cap' } }
  }
  const otherReason = otherHostAccountsSkipReason(
    accounts,
    activeId,
    readPausedAccountIds(settings, provider)
  )
  if (otherReason) {
    skipCache.set(provider, { key: dedupeKey, until: now + SKIP_DEDUPE_MS, reason: otherReason })
    return { result: { outcome: 'skipped', reason: otherReason } }
  }
  const launchPath = await resolveActiveLaunchHome(provider, deps, deadlineAt, nowFn)
  if (!launchPath) {
    return { result: { outcome: 'superseded' } }
  }
  if (provider === 'claude') {
    const billing = await withTimeoutResult(
      hasClaudeNonSubscriptionSettingsEnv(launchPath),
      Math.max(1, deadlineAt - nowFn())
    )
    if (!billing.ok || billing.value) {
      return { result: { outcome: 'external-login' } }
    }
  }
  return {
    ready: {
      settings,
      launchEnv,
      rateLimits,
      activeId,
      covered,
      launchPath,
      dedupeKey,
      deadlineAt,
      nowFn,
      superseded
    }
  }
}

async function resolveProactiveDestination(
  provider: OrderedAccountProvider,
  deps: ProactiveSoftCapSwitchDeps,
  ctx: ReadyProactiveSwitchContext,
  assertCurrent: () => void
): Promise<NextHostAccountResolution> {
  const bound = <T>(p: Promise<T>) =>
    boundedSwitchAwait(p, ctx.deadlineAt, ctx.nowFn, ctx.superseded)
  const search = () =>
    bound(
      resolveNextHostAccount({
        provider,
        settings: deps.settings(),
        observations: ctx.rateLimits?.cachedAccountUsage(provider, true),
        cooldowns: ctx.settings.accountCooldowns?.[provider],
        launchEnv: ctx.launchEnv,
        activeAccount: {
          id: ctx.activeId,
          home: ctx.launchPath,
          coveredBySystemDefault: ctx.covered
        },
        affectedChats: [],
        skipHistoryCheck: true,
        recordsRenewed: true,
        now: ctx.nowFn(),
        assertCurrent
      })
    )
  let next = await search()
  assertCurrent()
  const wait = Math.min(REREAD_WAIT_MS, ctx.deadlineAt - ctx.nowFn())
  if ('reason' in next && next.unread && wait > 0 && ctx.rateLimits?.readOtherAccounts) {
    await withTimeoutResult(
      ctx.rateLimits.readOtherAccounts(provider, next.unread)?.catch(() => {}) ?? Promise.resolve(),
      wait
    )
    assertCurrent()
    next = await search()
    assertCurrent()
  }
  return logNoAccountOnce(provider, next)
}

async function commitProactiveSwitch(
  provider: OrderedAccountProvider,
  deps: ProactiveSoftCapSwitchDeps,
  ctx: ReadyProactiveSwitchContext,
  next: Extract<NextHostAccountResolution, { candidate: unknown }>,
  current: () => boolean,
  skipCache: Map<OrderedAccountProvider, SkipCacheEntry>
): Promise<ProactiveSoftCapSwitchResult> {
  const lane = MANAGED_ACCOUNT_LANES[provider]
  const recorder = createManagedRollbackRecorder(
    provider,
    { settings: deps.settings, saveState: deps.saveState, now: ctx.nowFn },
    () => current() && ctx.nowFn() < ctx.deadlineAt,
    ctx.superseded,
    next.renewed
  )
  let [moved, settled] = [false, false]
  const sameHost = () => lane.hostId(deps.settings()) === ctx.activeId
  let selectP: Promise<{ activeAccountId: string | null } | undefined> | undefined
  try {
    selectP = deps.select(provider, next.candidate.id, recorder.beforeCommit)
    const selected = selectP
      ? await boundedSwitchAwait(selectP, ctx.deadlineAt, ctx.nowFn)
      : undefined
    settled = true
    moved = selected?.activeAccountId === next.candidate.id
    if (!moved) {
      return { outcome: 'superseded' }
    }
    skipCache.delete(provider)
    const toLabel =
      getManagedAccountDisplayName(
        ctx.settings.managedAccountDisplayNames,
        provider,
        next.candidate.id
      ) ?? next.candidate.label
    return { outcome: 'switched', fromId: ctx.activeId, toId: next.candidate.id, toLabel }
  } catch (error) {
    if (error === SWITCH_BOUNDED_TIMEOUT) {
      recorder.watchTimeout(selectP, next.candidate.id, sameHost)
      return { outcome: 'superseded' }
    }
    settled = true
    if (error !== ctx.superseded) {
      throw error
    }
    return { outcome: 'superseded' }
  } finally {
    if (settled && !moved && sameHost()) {
      recorder.rollback()
    }
  }
}

async function runProactiveSwitchAttempt(
  provider: OrderedAccountProvider,
  deps: ProactiveSoftCapSwitchDeps,
  skipCache: Map<OrderedAccountProvider, SkipCacheEntry>
): Promise<ProactiveSoftCapSwitchResult> {
  const prepared = await prepareProactiveSwitchContext(provider, deps, skipCache)
  if ('result' in prepared) {
    return prepared.result
  }
  const { ready: ctx } = prepared
  const lane = MANAGED_ACCOUNT_LANES[provider]
  // Before entering select, require an idle mutation queue; inside select, the queue's own stillIdle() guards commit.
  const canAdmit = () =>
    deps.canPrepare(provider) &&
    deps.hasActiveStreamingTurn?.(provider) !== true &&
    sameAutomaticSwitchSettings(provider, ctx.settings, deps.settings(), lane)
  const stillValidForCommit = () =>
    deps.hasActiveStreamingTurn?.(provider) !== true &&
    sameAutomaticSwitchSettings(provider, ctx.settings, deps.settings(), lane)
  const assertCurrent = () => {
    if (!canAdmit()) {
      throw ctx.superseded
    }
  }
  try {
    assertCurrent()
    const next = await resolveProactiveDestination(provider, deps, ctx, assertCurrent)
    if ('reason' in next) {
      skipCache.set(provider, {
        key: ctx.dedupeKey,
        until: ctx.nowFn() + SKIP_DEDUPE_MS,
        reason: next.reason
      })
      return { outcome: 'skipped', reason: next.reason }
    }
    return await commitProactiveSwitch(provider, deps, ctx, next, stillValidForCommit, skipCache)
  } catch (error) {
    if (error === ctx.superseded) {
      return { outcome: 'superseded' }
    }
    throw error
  }
}

export function createProactiveSoftCapSwitcher(deps: ProactiveSoftCapSwitchDeps) {
  const inFlight = new Map<OrderedAccountProvider, Promise<ProactiveSoftCapSwitchResult>>()
  const pendingRecheck = new Map<
    OrderedAccountProvider,
    {
      promise: Promise<ProactiveSoftCapSwitchResult>
      resolve: (result: ProactiveSoftCapSwitchResult) => void
    }
  >()
  const skipCache = new Map<OrderedAccountProvider, SkipCacheEntry>()

  const launch = (provider: OrderedAccountProvider): Promise<ProactiveSoftCapSwitchResult> => {
    const flight = runProactiveSwitchAttempt(provider, deps, skipCache)
      .catch((error: unknown): ProactiveSoftCapSwitchResult => {
        console.warn(`[accounts] Proactive soft-cap check failed for ${provider}:`, error)
        return { outcome: 'superseded' }
      })
      .finally(() => {
        if (inFlight.get(provider) !== flight) {
          return
        }
        inFlight.delete(provider)
        const pending = pendingRecheck.get(provider)
        if (pending) {
          pendingRecheck.delete(provider)
          void launch(provider).then(pending.resolve)
        }
      })
    inFlight.set(provider, flight)
    return flight
  }

  const check = (provider: ProactiveSoftCapProvider): Promise<ProactiveSoftCapSwitchResult> => {
    if (provider === 'antigravity') {
      return deps.checkAntigravity?.() ?? Promise.resolve({ outcome: 'no-cap' })
    }
    if (!inFlight.has(provider)) {
      return launch(provider)
    }
    const existing = pendingRecheck.get(provider)
    if (existing) {
      return existing.promise
    }
    const deferred = Promise.withResolvers<ProactiveSoftCapSwitchResult>()
    pendingRecheck.set(provider, deferred)
    return deferred.promise
  }

  const checkAll = (): Promise<void> =>
    Promise.all([check('claude'), check('codex'), check('antigravity')]).then(() => undefined)

  return { check, checkAll }
}
