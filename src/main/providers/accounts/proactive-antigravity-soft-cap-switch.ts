import { hasCrossedSoftUsageCap } from '#shared/agent-accounts/next-account-in-order'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { readAccountSoftUsageCap } from '#shared/settings/soft-usage-caps'
import { agySignsInWithPersonalGoogle } from '../../antigravity/acp/antigravity-host-acp'
import {
  isAgyCredentialSignedIn,
  readAgySwitchBackups
} from '../../antigravity/accounts/agy-quota-group'
import type { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import type { AntigravityAccountStore } from '../../antigravity/accounts/native-account-store'
import { storedAntigravityReading } from '../../antigravity/accounts/native-account-usage-schema'
import type { AntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import { antigravityChatSignIn } from '../../antigravity/chat/antigravity-chat-account'
import { savedChatAuthIsPersonal } from '../../antigravity/chat/antigravity-chat-route'
import {
  antigravitySignInHoldsNativeLogin,
  reserveAntigravityAutomaticLoginWrite
} from '../../antigravity/chat/antigravity-chat-sign-in'
import {
  AntigravityAutomaticSelectionBlocked,
  AntigravitySelectionSuperseded,
  type AntigravitySelectionGuard
} from '../../antigravity/credentials/native-account-selection-commit'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { createAgyCandidatePicker } from './automatic-antigravity-quota-cuts'
import {
  boundedSwitchAwait,
  onTimedOutSelect,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import {
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import { manualSoftCapOverrides, type ManualSoftCapOverrideStore } from './manual-soft-cap-override'

const SKIP_DEDUPE_MS = 60_000
const HOST_TARGET = { runtime: 'host' as const, wslDistro: null }

type ProactiveAntigravitySwitchResult =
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

type AntigravityRateLimits = Partial<
  Pick<RateLimitService, 'cachedAntigravityAccounts' | 'cachedUsageRevision'>
>

type AntigravityProactiveService = Pick<
  AntigravityAccountService,
  'serializeAutomaticSwitch' | 'automaticSelectionBlock'
> & {
  runPromptFreeUsageOp: <T>(
    operation: (deps: {
      store: Pick<AntigravityAccountStore, 'read'>
      parseCredential: (credentials: string) => AntigravityNativeCredential
    }) => Promise<T>
  ) => Promise<T | undefined>
}

type ProactiveAntigravityDeps = {
  settings: () => AccountSwitchSettings
  rateLimits: () => AntigravityRateLimits | null
  getService: () => Promise<AntigravityProactiveService>
  isAgyHostReady?: () => Promise<boolean>
  launchEnv: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv> | NodeJS.ProcessEnv
  hasActiveStreamingTurn?: () => boolean
  select: (
    service: AntigravityProactiveService,
    accountId: string,
    guard: AntigravitySelectionGuard
  ) => Promise<{ activeAccountId: string | null } | undefined>
  isSignInHoldingLogin?: () => boolean
  verifyPersonalGoogle?: (homePath: string) => Promise<boolean>
  reserveLoginWrite?: () => (() => void) | undefined
  manualOverrides?: ManualSoftCapOverrideStore
  now?: () => number
}

type SkipCacheEntry = { key: string; until: number; reason: AutomaticAccountSwitchSkipReason }
type AgySwitchBackups = NonNullable<ReturnType<typeof readAgySwitchBackups>>

function hasAnyConfiguredAntigravityCap(settings: AccountSwitchSettings): boolean {
  const caps = settings.softUsageCaps?.antigravity
  return Boolean(caps && Object.keys(caps).length > 0)
}

function buildAgyDedupeKey(
  settings: AccountSwitchSettings,
  selectedId: string,
  accountIds: ReadonlySet<string>,
  after: number,
  usageRevision: number
): string {
  return JSON.stringify([
    selectedId,
    after,
    settings.softUsageCaps?.antigravity ?? null,
    settings.pausedAccounts?.antigravity ?? null,
    [...accountIds],
    usageRevision
  ])
}

function resolveActiveAntigravityReading(
  rateLimits: AntigravityRateLimits | null,
  selected: AgySwitchBackups['selected']
) {
  const live = rateLimits
    ?.cachedAntigravityAccounts?.()
    ?.find((entry) => entry.accountId === selected.id)?.rateLimits
  const stored = storedAntigravityReading(selected, HOST_TARGET)
  return live && (!stored || live.updatedAt >= stored.updatedAt) ? live : (stored ?? null)
}

function checkAgyStaticPreconditions(
  settings: AccountSwitchSettings,
  deps: ProactiveAntigravityDeps
): ProactiveAntigravitySwitchResult | null {
  if (!isAutomaticSwitchingOn(settings, 'antigravity')) {
    return { outcome: 'disabled' }
  }
  if (!hasAnyConfiguredAntigravityCap(settings)) {
    return { outcome: 'no-cap' }
  }
  const signInHolding = deps.isSignInHoldingLogin ?? antigravitySignInHoldsNativeLogin
  if (!savedChatAuthIsPersonal(settings.antigravityChatAuth) || signInHolding()) {
    return { outcome: 'external-login' }
  }
  if (deps.hasActiveStreamingTurn?.() === true) {
    return { outcome: 'deferred-streaming' }
  }
  return null
}

function evaluateAgyProactiveCandidate(
  snapshot: AgySwitchBackups,
  settings: AccountSwitchSettings,
  deps: ProactiveAntigravityDeps,
  skipCache: { current: SkipCacheEntry | null },
  now: number,
  stillValid: () => boolean
):
  | {
      candidate: { accountId: string; label: string }
      chosen: AgySwitchBackups['backups'][number]
    }
  | { result: ProactiveAntigravitySwitchResult } {
  const softCap = readAccountSoftUsageCap(settings, 'antigravity', snapshot.selectedAccountId)
  if (!softCap) {
    return { result: { outcome: 'no-cap' } }
  }
  const rateLimits = deps.rateLimits()
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  const dedupeKey = buildAgyDedupeKey(
    settings,
    snapshot.selectedAccountId,
    snapshot.accountIds,
    after,
    rateLimits?.cachedUsageRevision?.() ?? 0
  )
  if (skipCache.current && skipCache.current.key === dedupeKey && now < skipCache.current.until) {
    return { result: { outcome: 'skipped', reason: skipCache.current.reason } }
  }
  const reading = resolveActiveAntigravityReading(rateLimits, snapshot.selected)
  if (!reading || reading.status !== 'ok' || reading.error !== null) {
    return { result: { outcome: 'no-reading' } }
  }
  const manual = (deps.manualOverrides ?? manualSoftCapOverrides).resolve({
    provider: 'antigravity',
    accountId: snapshot.selectedAccountId,
    floor: after,
    isManualPick: after > 0,
    cap: softCap,
    reading,
    now
  })
  if (manual.beforeFloor) {
    return { result: { outcome: 'before-floor' } }
  }
  // Match createAgyCandidatePicker freshness so stale readings never trigger a switch to an equally stale backup.
  if (
    !hasCrossedSoftUsageCap(reading, softCap, now, {
      staleMs: STALE_THRESHOLD_MS,
      retainStale: false,
      suppressedSoftCapWindows: manual.suppressedSoftCapWindows
    })
  ) {
    skipCache.current = null
    return { result: { outcome: 'under-cap' } }
  }
  const pick = snapshot.backups.length
    ? createAgyCandidatePicker(
        snapshot.backups,
        settings,
        HOST_TARGET,
        now,
        STALE_THRESHOLD_MS,
        stillValid
      )('all')
    : { reason: snapshot.noBackupReason }
  if (!pick || !stillValid()) {
    return { result: { outcome: 'superseded' } }
  }
  if ('reason' in pick) {
    skipCache.current = { key: dedupeKey, until: now + SKIP_DEDUPE_MS, reason: pick.reason }
    return { result: { outcome: 'skipped', reason: pick.reason } }
  }
  const chosen = snapshot.backups.find((entry) => entry.account.id === pick.candidate.accountId)
  if (!chosen || !isAgyCredentialSignedIn(chosen.parsed, now)) {
    return { result: { outcome: 'superseded' } }
  }
  return { candidate: pick.candidate, chosen }
}

async function commitAgyProactiveSwitch(args: {
  service: AntigravityProactiveService
  settings: AccountSwitchSettings
  deps: ProactiveAntigravityDeps
  fromId: string
  candidate: { accountId: string; label: string }
  chosen: AgySwitchBackups['backups'][number]
  deadlineAt: number
  nowFn: () => number
  stillValid: () => boolean
  skipCache: { current: SkipCacheEntry | null }
}): Promise<ProactiveAntigravitySwitchResult> {
  const {
    service,
    settings,
    deps,
    fromId,
    candidate,
    chosen,
    deadlineAt,
    nowFn,
    stillValid,
    skipCache
  } = args
  const env = await boundedSwitchAwait(
    Promise.resolve(deps.launchEnv(settings)),
    deadlineAt,
    nowFn
  ).catch((error: unknown) =>
    error === SWITCH_BOUNDED_TIMEOUT ? undefined : Promise.reject(error)
  )
  if (!env || !stillValid()) {
    return { outcome: 'superseded' }
  }
  const homePath = resolveAntigravityHostHome(env, process.platform)
  const verifyPersonal = deps.verifyPersonalGoogle ?? agySignsInWithPersonalGoogle
  const reserveWrite = deps.reserveLoginWrite ?? reserveAntigravityAutomaticLoginWrite
  let releaseWrite: (() => void) | undefined
  let settled = false
  let timedOut = false
  let selectP: Promise<{ activeAccountId: string | null } | undefined> | undefined
  const stillWithinDeadline = () => !timedOut && stillValid() && nowFn() < deadlineAt
  try {
    selectP = deps.select(service, candidate.accountId, {
      source: fromId,
      kind: 'chat',
      prepare: async () => {
        if (!stillWithinDeadline() || !isAgyCredentialSignedIn(chosen.parsed, nowFn())) {
          return undefined
        }
        const personal = await boundedSwitchAwait(
          verifyPersonal(homePath),
          deadlineAt,
          nowFn,
          new AntigravitySelectionSuperseded()
        )
        return () => {
          if (
            !personal ||
            !stillWithinDeadline() ||
            !isAgyCredentialSignedIn(chosen.parsed, nowFn()) ||
            !(releaseWrite = reserveWrite())
          ) {
            throw new AntigravitySelectionSuperseded()
          }
        }
      }
    })
    const selected = await boundedSwitchAwait(selectP, deadlineAt, nowFn)
    settled = true
    if (selected?.activeAccountId !== candidate.accountId) {
      return { outcome: 'superseded' }
    }
    skipCache.current = null
    return { outcome: 'switched', fromId, toId: candidate.accountId, toLabel: candidate.label }
  } catch (error) {
    if (error === SWITCH_BOUNDED_TIMEOUT) {
      timedOut = true
      onTimedOutSelect(selectP, candidate.accountId, () => {
        releaseWrite?.()
      })
      return { outcome: 'superseded' }
    }
    settled = true
    if (error instanceof AntigravityAutomaticSelectionBlocked) {
      return { outcome: 'busy' }
    }
    if (error instanceof AntigravitySelectionSuperseded) {
      return { outcome: 'superseded' }
    }
    throw error
  } finally {
    if (settled) {
      releaseWrite?.()
    }
  }
}

async function runAgyProactiveAttempt(
  deps: ProactiveAntigravityDeps,
  skipCache: { current: SkipCacheEntry | null }
): Promise<ProactiveAntigravitySwitchResult> {
  const nowFn = deps.now ?? Date.now
  const blocked = checkAgyStaticPreconditions(deps.settings(), deps)
  if (blocked) {
    return blocked
  }
  if (deps.isAgyHostReady && !(await deps.isAgyHostReady())) {
    return { outcome: 'disabled' }
  }
  const service = await deps.getService()
  return service.serializeAutomaticSwitch(async () => {
    const now = nowFn()
    const settings = deps.settings()
    const reblocked = checkAgyStaticPreconditions(settings, deps)
    if (reblocked) {
      return reblocked
    }
    const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
    const selectionBlock = await boundedSwitchAwait(
      service.automaticSelectionBlock('chat'),
      deadlineAt,
      nowFn
    ).catch((error: unknown) =>
      error === SWITCH_BOUNDED_TIMEOUT ? ('busy' as const) : Promise.reject(error)
    )
    if (selectionBlock !== null) {
      return { outcome: 'busy' }
    }
    const signInRev = antigravityChatSignIn.get().revision
    const envRev = hostShellEnvironmentRevision()
    const signInHolding = deps.isSignInHoldingLogin ?? antigravitySignInHoldsNativeLogin
    const stillValid = () => {
      const latest = deps.settings()
      return (
        isAutomaticSwitchingOn(latest, 'antigravity') &&
        deps.hasActiveStreamingTurn?.() !== true &&
        !signInHolding() &&
        sameAutomaticSwitchSettings('antigravity', settings, latest) &&
        latest.antigravityChatAuth === settings.antigravityChatAuth &&
        latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
        latest.nativeChatShellEnvironmentVariables ===
          settings.nativeChatShellEnvironmentVariables &&
        antigravityChatSignIn.get().revision === signInRev &&
        hostShellEnvironmentRevision() === envRev
      )
    }

    const snapshot = await boundedSwitchAwait(
      service.runPromptFreeUsageOp(async ({ store, parseCredential }) =>
        readAgySwitchBackups(
          await store.read(),
          parseCredential,
          readPausedAccountIds(settings, 'antigravity'),
          now
        )
      ),
      deadlineAt,
      nowFn
    ).catch((error: unknown) =>
      error === SWITCH_BOUNDED_TIMEOUT ? undefined : Promise.reject(error)
    )
    if (!stillValid()) {
      return { outcome: 'superseded' }
    }
    if (!snapshot) {
      return { outcome: 'no-cap' }
    }
    const evaluated = evaluateAgyProactiveCandidate(
      snapshot,
      settings,
      deps,
      skipCache,
      now,
      stillValid
    )
    if ('result' in evaluated) {
      return evaluated.result
    }
    return commitAgyProactiveSwitch({
      service,
      settings,
      deps,
      fromId: snapshot.selectedAccountId,
      candidate: evaluated.candidate,
      chosen: evaluated.chosen,
      deadlineAt,
      nowFn,
      stillValid,
      skipCache
    })
  })
}

export function createProactiveAntigravitySoftCapSwitcher(deps: ProactiveAntigravityDeps) {
  let inFlight: Promise<ProactiveAntigravitySwitchResult> | null = null
  let pendingRecheck: {
    promise: Promise<ProactiveAntigravitySwitchResult>
    resolve: (result: ProactiveAntigravitySwitchResult) => void
  } | null = null
  const skipCache: { current: SkipCacheEntry | null } = { current: null }

  const launch = (): Promise<ProactiveAntigravitySwitchResult> => {
    const flight = runAgyProactiveAttempt(deps, skipCache)
      .catch((error: unknown): ProactiveAntigravitySwitchResult => {
        console.warn('[accounts] Proactive soft-cap check failed for antigravity:', error)
        return { outcome: 'superseded' }
      })
      .finally(() => {
        if (inFlight !== flight) {
          return
        }
        inFlight = null
        if (pendingRecheck) {
          const pending = pendingRecheck
          pendingRecheck = null
          void launch().then(pending.resolve)
        }
      })
    inFlight = flight
    return flight
  }

  const check = (): Promise<ProactiveAntigravitySwitchResult> => {
    if (!inFlight) {
      return launch()
    }
    if (pendingRecheck) {
      return pendingRecheck.promise
    }
    pendingRecheck = Promise.withResolvers<ProactiveAntigravitySwitchResult>()
    return pendingRecheck.promise
  }

  return { check }
}
