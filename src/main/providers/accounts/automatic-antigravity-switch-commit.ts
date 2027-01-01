import {
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '#shared/settings/host-owned-settings'
import type { AntigravityOutgoingQuotaHit } from '../../antigravity/accounts/antigravity-quota-limit-usage'
import {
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
import { isTerminal } from './automatic-antigravity-switch-deferral'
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
import { agyQuotaCut, nextManagedSwitchState } from './automatic-switch-source-recording'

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
    candidateAccountId: string
  }
) {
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
    const quotaInput = agyQuotaCut(other)
    const otherReset = quotaInput ? cutCooldownResetAt(quotaInput, now) : 0
    if (quotaInput && otherReset <= now && !other.onward) {
      continue
    }
    if (eligible) {
      departed.add(otherId)
    }
    if (otherGroup === group) {
      if (otherReset > now) {
        resetAt = Math.max(resetAt, otherReset)
      }
      if (canJoin) {
        handledHops.set(otherId, other.onward ? root.visited.size + 1 : undefined)
      }
    }
  }
  const walkIds = [...departed]
  return { resetAt, handledHops, walkIds }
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
  walkIds: readonly string[]
  handledHops: ReadonlyMap<string, number | undefined>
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
  const { trigger, cutId, source, candidate, chosen, resetAt, deps } = args
  const { entryDeadlineAt, current, service, commitAtCut, waiting } = args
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
    const seenHitIds = new Set<string>()
    const quotaHits: AntigravityOutgoingQuotaHit[] = []
    if (args.group !== 'all') {
      const nowAt = deps.now()
      const candidates = [trigger, ...args.eligibleCuts.map((e) => e.trigger)]
      for (const candidateCut of candidates) {
        const id = quotaCuts.agyCutId(candidateCut)
        if (seenHitIds.has(id) || !args.handledHops.has(id)) {
          continue
        }
        seenHitIds.add(id)
        const quotaCut = agyQuotaCut(candidateCut)
        const cutWindow = candidateCut.onward ? candidateCut.onward.window : candidateCut.cut.window
        if (
          !quotaCut ||
          candidateCut.spentHost ||
          !isProvenChargeCut(candidateCut) ||
          cutWindow === 'credits'
        ) {
          continue
        }
        const explicitResetsAt =
          typeof quotaCut.resetsAt === 'number' &&
          Number.isFinite(quotaCut.resetsAt) &&
          quotaCut.resetsAt > quotaCut.turnEndedAt
            ? quotaCut.resetsAt
            : null
        if (explicitResetsAt === null && !cutWindow) {
          continue
        }
        quotaHits.push({
          group: args.group,
          ...(cutWindow ? { window: cutWindow } : {}),
          explicitResetsAt,
          fallbackResetsAt: cutCooldownResetAt(quotaCut, nowAt),
          at: Math.min(quotaCut.turnEndedAt, nowAt)
        })
      }
    }
    try {
      selectP = applyAntigravityAccountSelection(
        deps.runtime,
        service,
        { target: hostTarget, accountId: candidate.accountId, movesRunningSessions: true },
        {
          source,
          kind: isTerminal({ trigger }) ? 'terminal' : 'chat',
          ...(quotaHits.length > 0 ? { quotaHits } : {}),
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
              args.scanned
            )
            recorded = nextManagedSwitchState(
              beforeState,
              'antigravity',
              queued.cooldowns,
              quotaCuts.agyWalkBatch([...queued.walkUpdates, ...args.walkIds], source),
              at
            )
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
                trigger.spentHost?.() === false ||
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
