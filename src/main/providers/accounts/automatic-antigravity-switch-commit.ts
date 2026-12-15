import {
  cutCooldownResetAt,
  formatHandledSwitchWalkEntry,
  nextAutomaticAccountSwitchState,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import {
  agyCooldownKey,
  isAgyCredentialSignedIn,
  type AgyQuotaGroup
} from '../../antigravity/agy-quota-group'
import { reserveAntigravityAutomaticLoginWrite } from '../../antigravity/antigravity-chat-sign-in'
import { agySignsInWithPersonalGoogle } from '../../antigravity/antigravity-host-acp'
import type { AntigravityAccountService } from '../../antigravity/native-account-service'
import type { AntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import {
  AntigravitySelectionSuperseded,
  isDefinitePrePublishFailure
} from '../../antigravity/native-account-selection-commit'
import type { StoredAntigravityAccount } from '../../antigravity/native-account-store'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  HostAutomaticAccountSwitchRequest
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
    candidateAccountId: string
  }
) {
  const groupResets: Record<string, number> = {}
  const seenCuts = new Set([cutId])
  for (const { trigger: other, source: account, group: otherGroup, cutId: otherId } of cuts) {
    if (account !== source || !deps.isCurrent(other)) {
      continue
    }
    const root = readHandledSwitchRoot(deps.handled, otherId)
    const canJoin =
      !root.stopped && !root.visited.has(source) && !root.visited.has(deps.candidateAccountId)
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
    if (otherGroup === group) {
      if (otherReset > now) {
        resetAt = Math.max(resetAt, otherReset)
      }
      if (canJoin) {
        seenCuts.add(otherId)
      }
    } else if (otherReset > now) {
      const key = agyCooldownKey(source, otherGroup)
      groupResets[key] = Math.max(groupResets[key] ?? 0, otherReset)
    }
  }
  const handledIds = [...seenCuts].map((id) => formatHandledSwitchWalkEntry(id, [source]))
  return { resetAt, handledIds, groupResets }
}

export async function recordAgySwitchOnlyStop(
  cutId: string,
  source: string,
  deadlineAt: number,
  deps: {
    saveState: (patch: AccountSwitchStatePatch) => void
    settings: () => AccountSwitchSettings
    flushState: () => Promise<void>
    now: () => number
  }
): Promise<AccountSwitchSettings> {
  deps.saveState(
    recordHandledSwitchCuts(deps.settings(), 'antigravity', [
      formatHandledSwitchWalkEntry(cutId, [source], true)
    ])
  )
  await boundedSwitchAwait(deps.flushState(), deadlineAt, deps.now).catch(() => {})
  return deps.settings()
}

export function commitAgySwitchSelection(args: {
  trigger: AutomaticAccountSwitchCut
  cutId: string
  source: string
  group: AgyQuotaGroup
  candidate: { accountId: string; label: string }
  chosen: { account: StoredAntigravityAccount; parsed: AntigravityNativeCredential } | undefined
  resetAt: number
  handledIds: readonly string[]
  groupResets: Record<string, number> | undefined
  eligibleCuts: readonly { trigger: AutomaticAccountSwitchCut }[]
  reasons: readonly AutomaticAccountSwitchSkip[]
  onwardMeta: { label?: string; hop?: number } | undefined
  waiting: Parameters<typeof quotaCuts.queuedAgyCooldowns>[0]
  homePath: string
  entryDeadlineAt: number
  current: () => boolean
  swallows: (error: unknown, prePublish: boolean) => boolean
  service: AntigravityAccountService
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
  const {
    trigger,
    cutId,
    source,
    group,
    candidate,
    chosen,
    resetAt,
    handledIds,
    groupResets,
    eligibleCuts,
    reasons,
    onwardMeta,
    waiting,
    homePath,
    entryDeadlineAt,
    current,
    swallows,
    service,
    commitAtCut,
    onSettingsUpdated,
    deps
  } = args
  const { cut, home, onward } = trigger
  const hostTarget = { runtime: 'host' as const, wslDistro: null }
  return commitAtCut(trigger, async () => {
    if (
      !current() ||
      (!onward && !cut.switchOnly && resetAt <= deps.now()) ||
      deps.now() >= entryDeadlineAt
    ) {
      return undefined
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
            recorded = nextAutomaticAccountSwitchState(
              beforeState,
              'antigravity',
              resetAt > at ? agyCooldownKey(source, group) : undefined,
              resetAt,
              handledIds,
              at,
              quotaCuts.queuedAgyCooldowns(waiting, source, home, beforeState, at, groupResets)
            )
            deps.saveState(recorded)
            onSettingsUpdated(deps.settings())
            await boundedSwitchAwait(
              deps.flushState(),
              entryDeadlineAt,
              deps.now,
              new AntigravitySelectionSuperseded()
            )
            const personal = await boundedSwitchAwait(
              agySignsInWithPersonalGoogle(homePath),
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
            handledIds,
            reasons,
            eligibleCuts,
            onwardMeta
          )
        : undefined
    } catch (error) {
      if (error === SWITCH_BOUNDED_TIMEOUT) {
        quotaCuts.settleAgyTimedOutSelect(
          selectP,
          candidate.accountId,
          () => ({ beforeState, recorded, releaseWrite }),
          isDefinitePrePublishFailure,
          deps
        )
        return undefined
      }
      settled = true
      definiteUnpublished = isDefinitePrePublishFailure(error)
      if (!swallows(error, definiteUnpublished && !releaseWrite)) {
        throw error
      }
      return undefined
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
