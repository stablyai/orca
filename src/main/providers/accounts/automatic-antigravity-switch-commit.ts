import {
  cutCooldownResetAt,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import {
  agyCooldownKey,
  agyRefusalPatch,
  isAgyCredentialSignedIn,
  type AgyQuotaGroup
} from '../../antigravity/accounts/agy-quota-group'
import { reserveAntigravityAutomaticLoginWrite } from '../../antigravity/chat/antigravity-chat-sign-in'
import { agySignsInWithPersonalGoogle } from '../../antigravity/acp/antigravity-host-acp'
import type { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import type { AntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  AntigravitySelectionSuperseded,
  isDefinitePrePublishFailure
} from '../../antigravity/credentials/native-account-selection-commit'
import type { StoredAntigravityAccount } from '../../antigravity/accounts/native-account-store'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import {
  isProvenChargeCut,
  type AutomaticAccountSwitchCut,
  type AutomaticAccountSwitchResult,
  type AutomaticAccountSwitchSkip,
  type HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { recordHandledSwitchCuts } from './automatic-switch-reason'

type Runtime = Parameters<typeof applyAntigravityAccountSelection>[0]

export function collectAgyGroupResets(
  cuts: ReturnType<typeof quotaCuts.readAgySwitchCuts>['cuts'],
  source: string,
  group: AgyQuotaGroup,
  cutId: string,
  resetAt: number,
  now: number,
  deps: {
    isCurrent: HostAutomaticAccountSwitchRequest['isCurrent']
    handled: ReadonlySet<string>
    reasons: readonly AutomaticAccountSwitchSkip[]
    accountCount: number
    triggerHop: number | undefined
    chargeTrigger: boolean
    candidateAccountId: string
  }
) {
  let cooldownResetAt = deps.chargeTrigger ? resetAt : 0
  const groupResets: Record<string, number> = {}
  const refusals: Record<string, number> = {}
  const handledHops = new Map([[cutId, deps.triggerHop]])
  const departed = new Set([cutId])
  const skipped = new Set(deps.reasons.map((r) => r.cut))
  for (const { trigger: other, source: account, group: otherGroup, cutId: otherId } of cuts) {
    if (account !== source || !deps.isCurrent(other)) {
      continue
    }
    const root = readHandledSwitchRoot(deps.handled, otherId)
    const auth = other.onward && (other.onward.cause ?? 'signed-out') === 'signed-out'
    const eligible =
      !root.stopped && !root.visited.has(source) && root.present === !!other.onward && !auth
    const canJoin =
      eligible &&
      !skipped.has(other) &&
      !root.visited.has(deps.candidateAccountId) &&
      root.visited.size < deps.accountCount - 1
    const quotaInput = other.onward
      ? other.onward.cause === 'quota'
        ? { resetsAt: other.onward.resetsAt, turnEndedAt: other.onward.signedOutAt }
        : null
      : other.cut.switchOnly
        ? null
        : other.cut
    const otherReset = quotaInput ? cutCooldownResetAt(quotaInput, now) : 0
    if (quotaInput && otherReset <= now && !other.onward) {
      continue
    }
    if (eligible) {
      departed.add(otherId)
    }
    if (quotaInput && otherReset > now && isProvenChargeCut(other)) {
      const key = agyCooldownKey(source, otherGroup)
      refusals[key] = Math.max(refusals[key] ?? 0, quotaInput.turnEndedAt)
    }
    if (otherGroup === group) {
      if (otherReset > now) {
        resetAt = Math.max(resetAt, otherReset)
        if (isProvenChargeCut(other)) {
          cooldownResetAt = Math.max(cooldownResetAt, otherReset)
        }
      }
      if (canJoin) {
        handledHops.set(otherId, other.onward ? root.visited.size + 1 : undefined)
      }
    } else if (otherReset > now && isProvenChargeCut(other)) {
      const key = agyCooldownKey(source, otherGroup)
      groupResets[key] = Math.max(groupResets[key] ?? 0, otherReset)
    }
  }
  const walkIds = [...departed]
  return { resetAt, cooldownResetAt, handledHops, walkIds, groupResets, refusals }
}

// Keep a live service's overflow stops from rotating the durable FIFO on every sweep.
const stoppedByService = new WeakMap<AntigravityAccountService, Set<string>>()
export function agyStopped(service: AntigravityAccountService, id: string) {
  return stoppedByService.get(service)?.has(id) === true
}

export async function recordAgySwitchOnlyStops(
  ids: string[],
  source: string,
  deadlineAt: number,
  service: AntigravityAccountService,
  deps: Parameters<typeof commitAgySwitchSelection>[0]['deps']
) {
  const updates = quotaCuts.agyWalkBatch(ids, source, true)
  deps.saveState(recordHandledSwitchCuts(deps.settings(), 'antigravity', updates))
  const saved = deps.settings()
  const stopped = stoppedByService.get(service) ?? new Set<string>()
  stoppedByService.set(service, stopped)
  for (const id of ids) {
    stopped.add(id)
    if (stopped.size > 1024) {
      stopped.delete(stopped.values().next().value!)
    }
  }
  await boundedSwitchAwait(deps.flushState(), deadlineAt, deps.now).catch(() => {})
  return saved
}

export function commitAgySwitchSelection(args: {
  trigger: AutomaticAccountSwitchCut
  cutId: string
  source: string
  group: AgyQuotaGroup
  candidate: { accountId: string; label: string }
  chosen: { account: StoredAntigravityAccount; parsed: AntigravityNativeCredential } | undefined
  resetAt: number
  cooldownResetAt: number
  walkIds: readonly string[]
  handledHops: ReadonlyMap<string, number | undefined>
  groupResets: Record<string, number> | undefined
  refusals: Record<string, number>
  eligibleCuts: readonly { trigger: AutomaticAccountSwitchCut }[]
  reasons: readonly AutomaticAccountSwitchSkip[]
  onwardMeta: { label?: string; hop?: number } | undefined
  scanned: Set<quotaCuts.QueuedCuts>
  waiting: Parameters<typeof quotaCuts.queuedAgyChanges>[0]
  homePath: string
  entryDeadlineAt: number
  current: () => boolean
  swallows: (error: unknown, prePublish: boolean) => boolean
  service: AntigravityAccountService
  stop?: HostAutomaticAccountSwitchRequest['stop']
  commitAtCut: HostAutomaticAccountSwitchRequest['commitAtCut']
  onSettingsUpdated: (next: AccountSwitchSettings) => void
  deps: {
    runtime: Runtime
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    now: () => number
  }
}): Promise<AutomaticAccountSwitchResult | undefined> {
  const { trigger, cutId, source, group, candidate, chosen, resetAt, deps } = args
  const { entryDeadlineAt, current, service, commitAtCut, waiting, groupResets } = args
  const { cut, home, onward } = trigger
  const hostTarget = { runtime: 'host' as const, wslDistro: null }
  return commitAtCut(trigger, async () => {
    if (
      !current() ||
      (!onward && !cut.switchOnly && resetAt <= deps.now()) ||
      deps.now() >= entryDeadlineAt
    ) {
      return args.stop?.(deps.now() >= entryDeadlineAt ? 'timeout' : 'person_or_newer_work')
    }
    let recorded: AccountSwitchStatePatch | undefined
    let beforeState: AccountSwitchSettings | undefined
    let releaseWrite: (() => void) | undefined
    let [committed, definiteUnpublished, settled] = [false, false, false]
    const stillEligible = (at: number) =>
      current() &&
      at < entryDeadlineAt &&
      (onward || cut.switchOnly || resetAt > at) &&
      chosen &&
      isAgyCredentialSignedIn(chosen.parsed, at)
    let selectP: ReturnType<typeof applyAntigravityAccountSelection> | undefined
    try {
      selectP = applyAntigravityAccountSelection(
        deps.runtime,
        service,
        { target: hostTarget, accountId: candidate.accountId, movesRunningSessions: true },
        {
          source,
          prepare: async () => {
            const at = deps.now()
            beforeState = deps.settings()
            const r = readHandledSwitchRoot(
              readAutomaticAccountSwitchHandledCuts(beforeState, 'antigravity'),
              cutId
            )
            if (
              !stillEligible(at) ||
              r.stopped ||
              r.visited.has(candidate.accountId) ||
              (onward ? !r.present || r.visited.has(source) : r.present)
            ) {
              return undefined
            }
            const queued = quotaCuts.queuedAgyChanges(
              waiting,
              source,
              home,
              beforeState,
              at,
              args.scanned,
              groupResets,
              args.refusals
            )
            recorded = {
              ...nextAutomaticAccountSwitchState(
                beforeState,
                'antigravity',
                args.cooldownResetAt > at ? agyCooldownKey(source, group) : undefined,
                args.cooldownResetAt,
                quotaCuts.agyWalkBatch([...queued.walkUpdates, ...args.walkIds], source),
                at,
                queued.resets
              ),
              ...agyRefusalPatch(beforeState, queued.refusals)
            }
            deps.saveState(recorded)
            args.onSettingsUpdated(deps.settings())
            await boundedSwitchAwait(
              deps.flushState(),
              entryDeadlineAt,
              deps.now,
              new AntigravitySelectionSuperseded()
            )
            const personal = await boundedSwitchAwait(
              agySignsInWithPersonalGoogle(args.homePath),
              entryDeadlineAt,
              deps.now,
              new AntigravitySelectionSuperseded()
            )
            return () => {
              if (
                !personal ||
                !stillEligible(deps.now()) ||
                !(releaseWrite = reserveAntigravityAutomaticLoginWrite())
              ) {
                throw new AntigravitySelectionSuperseded()
              }
            }
          }
        }
      )
      const selected = await boundedSwitchAwait(selectP, entryDeadlineAt, deps.now)
      settled = true
      committed = selected?.activeAccountId === candidate.accountId
      return committed
        ? quotaCuts.buildAgySwitchOutcome(
            trigger,
            candidate.label,
            args.handledHops,
            args.reasons,
            args.eligibleCuts,
            args.onwardMeta
          )
        : args.stop?.('switch_failed')
    } catch (error) {
      if (error === SWITCH_BOUNDED_TIMEOUT) {
        quotaCuts.settleAgyTimedOutSelect(
          selectP,
          candidate.accountId,
          () => ({ beforeState, recorded, releaseWrite }),
          isDefinitePrePublishFailure,
          deps
        )
        return args.stop?.('timeout')
      }
      settled = true
      definiteUnpublished = isDefinitePrePublishFailure(error)
      if (!args.swallows(error, definiteUnpublished && !releaseWrite)) {
        throw error
      }
      return args.stop?.(deps.now() >= entryDeadlineAt ? 'timeout' : 'person_or_newer_work')
    } finally {
      if (settled) {
        releaseWrite?.()
      }
      await quotaCuts.restoreAgySwitchOnFailure(
        {
          ...deps,
          flushState: () =>
            boundedSwitchAwait(deps.flushState(), deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS, deps.now)
        },
        beforeState,
        recorded,
        settled && !committed && (!releaseWrite || definiteUnpublished)
      )
    }
  })
}
