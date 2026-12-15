import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  parseHandledSwitchWalkEntry,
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
import {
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
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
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
  const queue = waitingByService.get(service) ?? new Set<QueuedCuts>()
  waitingByService.set(service, queue)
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
      const quotaCut = trigger.onward
        ? trigger.onward.cause === 'quota'
          ? { resetsAt: trigger.onward.resetsAt, turnEndedAt: trigger.onward.signedOutAt }
          : null
        : trigger.cut.switchOnly
          ? null
          : trigger.cut
      if (!quotaCut) {
        continue
      }
      const at = cutCooldownResetAt(quotaCut, now)
      const key = agyCooldownKey(source, group)
      if (
        account === source &&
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
  | { candidate: { accountId: string; label: string } }
  | { reason: AutomaticAccountSwitchSkipReason }

export function createAgyCandidatePicker(
  backups: readonly { account: StoredAntigravityAccount }[],
  cooldowns: Readonly<Record<string, number>> | undefined,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  isCurrent: () => boolean
) {
  const cache = new Map<string, AgySwitchCandidateResolution>()
  return (group: AgyQuotaGroup, visited?: ReadonlySet<string>) => {
    const key = visited?.size ? `${group}|${[...visited].sort().join(',')}` : group
    let picked = cache.get(key)
    if (!picked) {
      picked = resolveAgySwitchCandidate(backups, cooldowns, group, target, now, staleMs, {
        isCurrent,
        visited
      })
      if (picked) {
        cache.set(key, picked)
      }
    }
    return picked
  }
}

export function resolveAgySwitchCandidate(
  backups: readonly { account: StoredAntigravityAccount }[],
  cooldowns: Readonly<Record<string, number>> | undefined,
  group: AgyQuotaGroup,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  options?: { isCurrent?: () => boolean; visited?: ReadonlySet<string> }
): AgySwitchCandidateResolution | undefined {
  const flags = { coolingDown: false }
  for (const { account } of backups) {
    if (options?.isCurrent && !options.isCurrent()) {
      return undefined
    }
    if (options?.visited?.has(account.id)) {
      continue
    }
    const stored = storedAntigravityReading(account, target)
    const freshReading =
      stored?.status === 'ok' && stored.error === null && now - stored.updatedAt <= staleMs
        ? stored
        : null
    if (
      isAgyAccountCoolingDown(cooldowns, account.id, group, now) ||
      agyReadingVetoesGroup(freshReading, group, now, staleMs)
    ) {
      flags.coolingDown = true
      continue
    }
    return {
      candidate: {
        accountId: account.id,
        label: getOptionalEmailAccountInlineLabel(account, 'Google account')
      }
    }
  }
  return { reason: pickAutomaticSwitchSkipReason(flags) }
}

export async function restoreAgySwitchOnFailure(
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
  },
  beforeState: AccountSwitchSettings | undefined,
  recorded: AccountSwitchStatePatch | undefined,
  shouldRestore: boolean
): Promise<void> {
  if (!shouldRestore || !recorded || !beforeState) {
    return
  }
  const { restoreAutomaticSwitchStatePatch } = await import('./automatic-switch-reason')
  const patch = restoreAutomaticSwitchStatePatch(
    deps.settings(),
    beforeState,
    recorded,
    'antigravity'
  )
  if (patch) {
    deps.saveState(patch)
    await deps.flushState()
  }
}

export function settleAgyTimedOutSelect(
  selectP: Promise<{ activeAccountId: string | null } | undefined> | undefined,
  accountId: string,
  getState: () => {
    beforeState: AccountSwitchSettings | undefined
    recorded: AccountSwitchStatePatch | undefined
    releaseWrite: (() => void) | undefined
  },
  isPrePublish: (error: unknown) => boolean,
  deps: Parameters<typeof restoreAgySwitchOnFailure>[0]
): void {
  void selectP
    ?.then(
      (s): { ok: boolean; err: unknown } => ({
        ok: s?.activeAccountId === accountId,
        err: undefined
      }),
      (err: unknown): { ok: boolean; err: unknown } => ({ ok: false, err })
    )
    .then(async ({ ok, err }) => {
      const { beforeState, recorded, releaseWrite } = getState()
      releaseWrite?.()
      const shouldRestore = !ok && (!releaseWrite || (err !== undefined && isPrePublish(err)))
      await restoreAgySwitchOnFailure(deps, beforeState, recorded, shouldRestore)
    })
    .catch(() => {})
}

export function buildAgySwitchOutcome(
  trigger: AutomaticAccountSwitchCut,
  movedTo: string,
  handledIds: readonly string[],
  reasons: readonly AutomaticAccountSwitchSkip[],
  eligibleCuts: readonly { trigger: AutomaticAccountSwitchCut }[],
  onwardMeta: { label?: string; hop?: number } | undefined
): AutomaticAccountSwitchResult {
  const handledSet = new Set(handledIds.map((id) => parseHandledSwitchWalkEntry(id)?.cutId ?? id))
  const skippedReasons = reasons.filter((e) => !handledSet.has(agyCutId(e.cut)))
  return {
    ...trigger,
    ...(onwardMeta
      ? {
          movedFrom: onwardMeta.label,
          hop: onwardMeta.hop,
          ...(trigger.onward?.cause ? { onwardCause: trigger.onward.cause } : {})
        }
      : {}),
    movedTo,
    handled: onwardMeta
      ? [trigger]
      : eligibleCuts.map((e) => e.trigger).filter((e) => handledSet.has(agyCutId(e))),
    ...(skippedReasons.length ? { skippedReasons } : {})
  }
}
