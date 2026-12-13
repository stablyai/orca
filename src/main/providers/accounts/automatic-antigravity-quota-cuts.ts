import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import {
  agyCooldownKey,
  agyReadingVetoesGroup,
  isAgyAccountCoolingDown,
  parseEligibleAgySwitchCut,
  type AgyQuotaGroup
} from '../../antigravity/agy-quota-group'
import { getOptionalEmailAccountInlineLabel } from '../../../shared/agent-accounts/managed-account-display-names'
import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StoredAntigravityAccount } from '../../antigravity/native-account-store'
import { storedAntigravityReading } from '../../antigravity/native-account-usage-schema'
import type { SwitchAccountCheckResult } from '../../rate-limits/service/service-types'
import {
  markAntigravityVaultAccountSignedOut,
  persistRejectedSwitchAccounts,
  pickAutomaticSwitchSkipReason,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/antigravity-chat-sign-in'
import type { AntigravityAccountService } from '../../antigravity/native-account-service'
import {
  sameAccountHome,
  usageLimitCutLaunch
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  automaticSwitchCutIdentity,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import type {
  AutomaticAccountSwitchCut,
  HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'

export const agyCutId = ({ id, cut }: AutomaticAccountSwitchCut) =>
  automaticSwitchCutIdentity(id, cut)

export const agyCutAccount = ({ record, cut, launchedAccountId }: AutomaticAccountSwitchCut) =>
  record ? usageLimitCutLaunch(record.launchedAccount, cut.fence).accountId : launchedAccountId

export function readAgySwitchCuts(
  input: HostAutomaticAccountSwitchRequest,
  settings: AccountSwitchSettings,
  now: number
) {
  const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  if (
    after >= now ||
    !savedChatAuthIsPersonal(settings.antigravityChatAuth) ||
    antigravitySignInHoldsNativeLogin()
  ) {
    return { cuts: [], handled }
  }
  const cuts = input.cuts.flatMap((trigger) => {
    if (!trigger.record && trigger.subject?.kind !== 'terminal') {
      return []
    }
    const parsed = parseEligibleAgySwitchCut(trigger, after, now, handled, {
      cutId: agyCutId(trigger),
      isCurrent: input.isCurrent,
      source: trigger.onward?.accountId ?? agyCutAccount(trigger),
      sameHome: !trigger.record || sameAccountHome(trigger.home, trigger.record.accountHome)
    })
    return parsed ? [parsed] : []
  })
  return { cuts, handled }
}

type QueuedCuts = {
  cuts: ReturnType<typeof readAgySwitchCuts>['cuts']
  isCurrent: HostAutomaticAccountSwitchRequest['isCurrent']
}

const waitingByService = new WeakMap<AntigravityAccountService, Set<QueuedCuts>>()

export function withQueuedAgyCuts<T>(
  service: AntigravityAccountService,
  request: QueuedCuts,
  run: (waiting: ReadonlySet<QueuedCuts>) => Promise<T>
): Promise<T> {
  let waiting = waitingByService.get(service)
  if (!waiting) {
    waiting = new Set()
    waitingByService.set(service, waiting)
  }
  const queue = waiting
  queue.add(request)
  return service.serializeAutomaticSwitch(() => {
    queue.delete(request)
    return run(queue)
  })
}

export function queuedAgyCooldowns(
  waiting: ReadonlySet<QueuedCuts>,
  source: string,
  home: AutomaticAccountSwitchCut['home'],
  settings: AccountSwitchSettings,
  now: number,
  prepared?: Readonly<Record<string, number>>
): Record<string, number> {
  const resets = { ...prepared }
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  const existing = settings.accountCooldowns?.antigravity
  for (const { cuts, isCurrent } of waiting) {
    for (const { trigger, source: account, group } of cuts) {
      const at = cutCooldownResetAt(trigger.cut, now)
      const key = agyCooldownKey(source, group)
      if (
        account === source &&
        !trigger.onward &&
        trigger.cut.turnEndedAt > after &&
        trigger.cut.turnEndedAt <= now &&
        Number.isFinite(at) &&
        at > Math.max(now, existing?.[key] ?? 0, resets[key] ?? 0) &&
        sameAccountHome(home, trigger.home) &&
        isCurrent(trigger)
      ) {
        resets[key] = at
      }
    }
  }
  return resets
}

export async function saveLateAgyCooldowns(
  waiting: ReadonlySet<QueuedCuts>,
  source: string,
  home: AutomaticAccountSwitchCut['home'],
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    now: () => number
  }
): Promise<void> {
  // Another cut can queue while the native login or a settings write is in progress.
  let seen = 0
  while (seen < waiting.size) {
    seen = waiting.size
    const settings = deps.settings()
    const resets = queuedAgyCooldowns(waiting, source, home, settings, deps.now())
    if (!Object.keys(resets).length) {
      return
    }
    deps.saveState({
      accountCooldowns: {
        ...settings.accountCooldowns,
        antigravity: { ...settings.accountCooldowns?.antigravity, ...resets }
      }
    })
    await deps.flushState()
  }
}

export type AgySwitchCandidateResolution =
  | {
      candidate: { accountId: string; label: string }
      rejected?: { id: string; signedOutAt: number }[]
    }
  | {
      reason: AutomaticAccountSwitchSkipReason
      rejected?: { id: string; signedOutAt: number }[]
      couldNotCheck?: true
    }

export function createAgyCandidatePicker(
  backups: readonly { account: StoredAntigravityAccount }[],
  cooldowns: Readonly<Record<string, number>> | undefined,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  rateLimits: {
    verifyAccountForSwitch: (
      provider: 'antigravity',
      accountId: string,
      lastAuthenticatedAt: number
    ) => Promise<SwitchAccountCheckResult>
    peekAccountSwitchCheck: (
      provider: 'antigravity',
      accountId: string,
      lastAuthenticatedAt: number
    ) => SwitchAccountCheckResult
  } | null,
  isCurrent: () => boolean
) {
  const byGroup = new Map<string, AgySwitchCandidateResolution>()
  /** `cacheOnly` reads only checks already settled, so a retried cut never reads an account twice. */
  return async (
    group: AgyQuotaGroup,
    cacheOnly = false,
    excludedAccountIds?: ReadonlySet<string>
  ): Promise<AgySwitchCandidateResolution | undefined> => {
    const excludedKey = excludedAccountIds?.size ? [...excludedAccountIds].sort().join(',') : ''
    const key = `${group}|${cacheOnly}|${excludedKey}`
    if (!byGroup.has(key)) {
      const verifyAccount = rateLimits
        ? cacheOnly
          ? async (id: string, at: number) =>
              rateLimits.peekAccountSwitchCheck('antigravity', id, at)
          : (id: string, at: number) => rateLimits.verifyAccountForSwitch('antigravity', id, at)
        : undefined
      const picked = await resolveAgySwitchCandidate(
        backups,
        cooldowns,
        group,
        target,
        now,
        staleMs,
        { verifyAccount, isCurrent, excludedAccountIds }
      )
      if (!picked) {
        return undefined
      }
      byGroup.set(key, picked)
    }
    return byGroup.get(key)
  }
}

export async function resolveAgySwitchCandidate(
  backups: readonly { account: StoredAntigravityAccount }[],
  cooldowns: Readonly<Record<string, number>> | undefined,
  group: AgyQuotaGroup,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  options?: {
    verifyAccount?: (
      accountId: string,
      lastAuthenticatedAt: number
    ) => Promise<SwitchAccountCheckResult>
    isCurrent?: () => boolean
    excludedAccountIds?: ReadonlySet<string>
  }
): Promise<AgySwitchCandidateResolution | undefined> {
  const flags = { coolingDown: false, notSignedIn: false, couldNotCheck: false }
  const rejected: { id: string; signedOutAt: number }[] = []
  for (const { account } of backups) {
    if (options?.isCurrent && !options.isCurrent()) {
      return undefined
    }
    if (options?.excludedAccountIds?.has(account.id)) {
      continue
    }
    if (isAgyAccountCoolingDown(cooldowns, account.id, group, now)) {
      flags.coolingDown = true
      continue
    }
    const stored = storedAntigravityReading(account, target)
    const freshReading =
      stored && stored.status === 'ok' && stored.error === null && now - stored.updatedAt <= staleMs
        ? stored
        : null
    if (agyReadingVetoesGroup(freshReading, group, now, staleMs)) {
      flags.coolingDown = true
      continue
    }
    if (options?.verifyAccount && !freshReading) {
      const check = await options.verifyAccount(account.id, account.updatedAt)
      if (options.isCurrent && !options.isCurrent()) {
        return undefined
      }
      if (check.kind === 'rejected') {
        rejected.push({ id: account.id, signedOutAt: check.signedOutAt })
        flags.notSignedIn = true
        continue
      }
      if (check.kind === 'unchecked') {
        flags.couldNotCheck = true
        continue
      }
      if (check.kind === 'ok' && agyReadingVetoesGroup(check.reading, group, now, staleMs)) {
        flags.coolingDown = true
        continue
      }
    }
    return {
      candidate: {
        accountId: account.id,
        label: getOptionalEmailAccountInlineLabel(account, 'Google account')
      },
      ...(rejected.length ? { rejected } : {})
    }
  }
  return {
    reason: pickAutomaticSwitchSkipReason(flags),
    ...(rejected.length ? { rejected } : {}),
    ...(flags.couldNotCheck ? { couldNotCheck: true as const } : {})
  }
}

export function persistAgyRejectedAccounts(
  service: Parameters<typeof markAntigravityVaultAccountSignedOut>[0],
  rejected: readonly { id: string; signedOutAt: number }[]
): Promise<void> {
  return persistRejectedSwitchAccounts(rejected, (id, at) =>
    markAntigravityVaultAccountSignedOut(service, id, at).then(() => undefined)
  ).catch((error: unknown) => {
    console.warn('[runtime] could not persist rejected Antigravity switch accounts', error)
  })
}
