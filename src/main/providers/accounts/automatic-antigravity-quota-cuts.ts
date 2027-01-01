import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  formatHandledSwitchWalkEntry,
  MAX_HANDLED_SWITCH_CUTS,
  readHandledSwitchRoot,
  readAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import { cooldownHolds } from '#shared/settings/account-fallback-cooldowns'
import {
  bucketAppliesToDemand,
  deriveAccountQuotaDemand,
  evaluatePayerDemand
} from '#shared/agent-accounts/next-account-in-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import {
  parseEligibleAgySwitchCut,
  type AgyQuotaGroup
} from '../../antigravity/accounts/agy-quota-group'
import { getOptionalEmailAccountInlineLabel } from '../../../shared/agent-accounts/managed-account-display-names'
import type { RateLimitRuntimeTarget } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StoredAntigravityAccount } from '../../antigravity/accounts/native-account-store'
import type { AntigravityOutgoingQuotaHit } from '../../antigravity/accounts/antigravity-quota-limit-usage'
import { storedAntigravityReading } from '../../antigravity/accounts/native-account-usage-schema'
import {
  pickAutomaticSwitchSkipReason,
  type AutomaticAccountSwitchSkipReason
} from './automatic-switch-reason'
import { savedChatAuthIsPersonal } from '../../antigravity/chat/antigravity-chat-route'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/chat/antigravity-chat-sign-in'
import type { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import {
  automaticSwitchCutIdentity,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import {
  agyCutAccount,
  isProvenChargeCut,
  type AutomaticAccountSwitchCut,
  type AutomaticAccountSwitchResult,
  type AutomaticAccountSwitchSkip,
  type HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'
import { agyQuotaCut } from './automatic-switch-source-recording'
export { agyCutAccount }

export const agyCutId = ({ id, cut }: AutomaticAccountSwitchCut) =>
  automaticSwitchCutIdentity(id, cut)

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

export type QueuedCuts = {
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

// All cuts in one publication leave the same source, so only the FIFO survivors need encoding.
export function agyWalkBatch(ids: readonly string[], source: string, stop = false) {
  const unique = [...new Set(ids.toReversed())]
  return unique
    .slice(0, MAX_HANDLED_SWITCH_CUTS)
    .toReversed()
    .map((id) => formatHandledSwitchWalkEntry(id, [source], stop))
}

export function outgoingQuotaHit(
  trigger: AutomaticAccountSwitchCut,
  group: AgyQuotaGroup,
  now: number
): AntigravityOutgoingQuotaHit | undefined {
  const cut = agyQuotaCut(trigger)
  const window = trigger.onward ? trigger.onward.window : trigger.cut.window
  if (
    !cut ||
    trigger.spentHost ||
    !isProvenChargeCut(trigger) ||
    group === 'all' ||
    window === 'credits' ||
    cut.turnEndedAt > now
  ) {
    return undefined
  }
  const resetsAt = cutCooldownResetAt(cut, now)
  if ((!window && cut.resetsAt === undefined) || !Number.isFinite(resetsAt) || resetsAt <= now) {
    return undefined
  }
  return {
    group,
    window,
    explicitResetsAt: cut.resetsAt ?? null,
    fallbackResetsAt: resetsAt,
    at: cut.turnEndedAt
  }
}

export function queuedAgyChanges(
  waiting: ReadonlySet<QueuedCuts>,
  source: string,
  home: AutomaticAccountSwitchCut['home'],
  settings: AccountSwitchSettings,
  now: number,
  scanned: Set<QueuedCuts>,
  quotaHits: AntigravityOutgoingQuotaHit[]
) {
  const walkUpdates: string[] = []
  const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
  const cooldowns = codec.emptyCooldownUpdates()
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  const payer = codec.hostCooldownPayer('antigravity', source)
  for (const request of waiting) {
    if (scanned.has(request)) {
      continue
    }
    scanned.add(request)
    const { cuts, isCurrent } = request
    for (const { trigger, source: account, group, cutId } of cuts) {
      if (
        account !== source ||
        !(trigger.cut.turnEndedAt > after && trigger.cut.turnEndedAt <= now) ||
        !sameAccountHome(home, trigger.home) ||
        !isCurrent(trigger) ||
        (trigger.onward && (trigger.onward.cause ?? 'signed-out') === 'signed-out')
      ) {
        continue
      }
      const quotaCut = agyQuotaCut(trigger)
      const at = quotaCut ? cutCooldownResetAt(quotaCut, now) : 0
      if (!trigger.onward && quotaCut && at <= now) {
        continue
      }
      const root = readHandledSwitchRoot(handled, cutId)
      if (root.stopped || root.visited.has(source) || root.present !== !!trigger.onward) {
        continue
      }
      walkUpdates.push(cutId)
      if (!quotaCut || !payer || !isProvenChargeCut(trigger) || quotaCut.turnEndedAt > now) {
        continue
      }
      const hit = outgoingQuotaHit(trigger, group, now)
      if (hit) {
        quotaHits.push(hit)
      }
      codec.mergeCooldownUpdates(
        cooldowns,
        codec.cooldownUpdatesFromCut('antigravity', payer, quotaCut, now, `a.${group}`)
      )
    }
  }
  return { cooldowns, walkUpdates }
}

export type AgySwitchCandidateResolution =
  | { candidate: { accountId: string; label: string } }
  | { reason: AutomaticAccountSwitchSkipReason }

export function createAgyCandidatePicker(
  backups: readonly { account: StoredAntigravityAccount }[],
  settings: AccountSwitchSettings,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  isCurrent: () => boolean
) {
  const marks = codec.indexProviderCooldowns('antigravity', settings.accountCooldowns?.antigravity)
  const cache = new Map<string, AgySwitchCandidateResolution>()
  return (group: AgyQuotaGroup, visited?: ReadonlySet<string>) => {
    const key = visited?.size ? `${group}|${JSON.stringify([...visited])}` : group
    let picked = cache.get(key)
    if (!picked) {
      picked = resolveAgySwitchCandidate(backups, settings, marks, group, target, now, staleMs, {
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

function resolveAgySwitchCandidate(
  backups: readonly { account: StoredAntigravityAccount }[],
  settings: AccountSwitchSettings,
  marks: codec.ProviderCooldownIndex,
  group: AgyQuotaGroup,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number,
  options?: { isCurrent?: () => boolean; visited?: ReadonlySet<string> }
): AgySwitchCandidateResolution | undefined {
  const demand = deriveAccountQuotaDemand({ provider: 'antigravity', group })
  const flags = { coolingDown: false }
  const later: { unknown?: AgySwitchCandidateResolution; spent?: AgySwitchCandidateResolution } = {}
  for (const { account } of backups) {
    if (options?.isCurrent && !options.isCurrent()) {
      return undefined
    }
    if (options?.visited?.has(account.id)) {
      continue
    }
    const stored = storedAntigravityReading(account, target)
    const payer = codec.hostCooldownPayer('antigravity', account.id)
    const saved = payer && marks.get(codec.cooldownPayerMapKey(payer))
    const usage = evaluatePayerDemand(demand, stored, now, { staleMs })
    if (
      saved?.some(
        ({ key, bucket }) =>
          bucketAppliesToDemand('antigravity', bucket, demand) &&
          cooldownHolds(settings, 'antigravity', key, stored, now)
      ) ||
      (usage.status === 'spent' && usage.freshUntil !== undefined)
    ) {
      flags.coolingDown = true
      continue
    }
    const resolution = {
      candidate: {
        accountId: account.id,
        label: getOptionalEmailAccountInlineLabel(account, 'Google account')
      }
    }
    if (usage.status === 'room') {
      return resolution
    }
    // Switching never reads Antigravity usage, so an old full reading only moves the account last.
    later[usage.status] ??= resolution
  }
  return later.unknown ?? later.spent ?? { reason: pickAutomaticSwitchSkipReason(flags) }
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
  handledHops: ReadonlyMap<string, number | undefined>,
  reasons: readonly AutomaticAccountSwitchSkip[],
  eligibleCuts: readonly { trigger: AutomaticAccountSwitchCut }[],
  onwardMeta: { label?: string; hop?: number } | undefined
): AutomaticAccountSwitchResult {
  const skippedReasons = reasons.filter((e) => !handledHops.has(agyCutId(e.cut)))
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
    handledHops,
    handled: eligibleCuts.map((e) => e.trigger).filter((e) => handledHops.has(agyCutId(e))),
    ...(skippedReasons.length ? { skippedReasons } : {})
  }
}
