import {
  mergeAutomaticAccountSwitchHandledCuts,
  readAutomaticAccountSwitchHandledCuts
} from '../../../shared/settings/host-owned-settings'
import {
  AntigravityAutomaticSelectionBlocked,
  AntigravitySelectionSuperseded,
  type AntigravityAutomaticSelectionBlock
} from '../../antigravity/native-account-selection-commit'
import { AntigravityKeychainAccessError } from '../../antigravity/native-macos-credentials'
import type { AutomaticAccountSwitchReason } from '../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { withSkipTelemetryReason } from '../../telemetry/automatic-account-switch-limit-telemetry'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip
} from './automatic-switch-adapter'

import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import { boundedSwitchAwait, SWITCH_LOCAL_OP_TIMEOUT_MS } from './automatic-switch-onward'

// Why: a busy agy account service says nothing about the other accounts, so the cut waits and
// retries; these bounds end every wait with a visible reason and keep retries from re-reading accounts.
const RETRY_MS = 10_000
const DEADLINE_MS = 45_000
const CUT_AGE_MS = 60_000
const MAX_DEFERRALS = 4
const MAX_MID_RUN_BUSY = 2
// A finished cut keeps its reason this long, as the sweep's own skip window does.
const FINISHED_KEEP_MS = 300_000
const MAX_TRACKED = 1024

type Entry = { trigger: AutomaticAccountSwitchCut; cutId: string }
type CutState = {
  firstDeferredAt: number
  deferrals: number
  midRunBusy: number
  nextRetryAt: number
  verifiedOnce: boolean
  finishedAt?: number
}
type ProviderState = { cuts: Map<string, CutState>; busyUntil: number }

const states = new WeakMap<object, ProviderState>()

const keyOf = ({ trigger, cutId }: Entry) => `${cutId}|${trigger.onward?.accountId ?? ''}`
// A terminal pane asks once per turn end and no sweep comes back for it, so its cuts keep no state.
const isTerminal = ({ trigger }: Entry) => !trigger.record && trigger.subject?.kind === 'terminal'
const couldNotCheck = (
  trigger: AutomaticAccountSwitchCut,
  telemetryReason?: AutomaticAccountSwitchReason
): AutomaticAccountSwitchSkip => {
  const skip: AutomaticAccountSwitchSkip = { cut: trigger, reason: 'could-not-check' }
  return telemetryReason ? withSkipTelemetryReason(skip, telemetryReason) : skip
}

export function agySwitchDeferral(
  service: object,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
) {
  const provider: ProviderState = states.get(service) ?? { cuts: new Map(), busyUntil: 0 }
  states.set(service, provider)
  const { cuts } = provider
  /** A note would repeat an onward hop's own, and a chat that moved on needs none. */
  const stopped = (entries: readonly Entry[], telemetryReason?: AutomaticAccountSwitchReason) =>
    entries
      .filter(({ trigger }) => !trigger.onward && isCurrent(trigger))
      .map(({ trigger }) => couldNotCheck(trigger, telemetryReason))
  const expired = (entry: Entry, cut: CutState | undefined, now: number) =>
    cut !== undefined &&
    (cut.finishedAt !== undefined ||
      now > cut.firstDeferredAt + DEADLINE_MS ||
      now > entry.trigger.cut.turnEndedAt + CUT_AGE_MS)
  const finish = (key: string, cut: CutState, now: number) => {
    cut.finishedAt ??= now
    cuts.delete(key)
    cuts.set(key, cut)
  }
  const prune = (now: number) => {
    for (const [key, cut] of cuts) {
      if (now - (cut.finishedAt ?? cut.firstDeferredAt) > FINISHED_KEEP_MS) {
        cuts.delete(key)
      }
    }
    for (const key of cuts.keys()) {
      if (cuts.size <= MAX_TRACKED) {
        break
      }
      cuts.delete(key)
    }
  }

  return {
    stopped,
    /** Which cuts to try now; held ones wait out their backoff, expired ones end without I/O. */
    split<E extends Entry>(entries: readonly E[], now: number) {
      prune(now)
      const due: E[] = []
      const held: E[] = []
      const ended: Entry[] = []
      for (const entry of entries) {
        if (isTerminal(entry)) {
          due.push(entry)
          continue
        }
        const key = keyOf(entry)
        const cut = cuts.get(key)
        if (expired(entry, cut, now)) {
          finish(key, cut!, now)
          ended.push(entry)
        } else if ((cut && now < cut.nextRetryAt) || now < provider.busyUntil) {
          if (!cut) {
            cuts.set(key, {
              firstDeferredAt: now,
              deferrals: 0,
              midRunBusy: 0,
              nextRetryAt: provider.busyUntil,
              verifiedOnce: false
            })
          }
          held.push(entry)
        } else {
          due.push(entry)
        }
      }
      return { due, held, expired: stopped(ended, 'timeout') }
    },
    /** True once this cut read its accounts in an attempt that was cut short. */
    cacheOnly: (entry: Entry) => cuts.get(keyOf(entry))?.verifiedOnce === true,
    /** Busy: each cut waits again, or ends with a reason once a bound is spent. */
    defer(
      entries: readonly Entry[],
      now: number,
      midRun: boolean,
      prior: readonly AutomaticAccountSwitchSkip[] = []
    ): { reasons: AutomaticAccountSwitchSkip[]; deferred?: AutomaticAccountSwitchCut[] } {
      provider.busyUntil = now + RETRY_MS
      const reasons = [...prior]
      const deferred: AutomaticAccountSwitchCut[] = []
      entries.forEach((entry, index) => {
        if (!isCurrent(entry.trigger)) {
          return
        }
        if (isTerminal(entry)) {
          deferred.push(entry.trigger)
          return
        }
        const key = keyOf(entry)
        const cut = cuts.get(key) ?? {
          firstDeferredAt: now,
          deferrals: 0,
          midRunBusy: 0,
          nextRetryAt: 0,
          verifiedOnce: false
        }
        cut.deferrals += 1
        // Only the first entry reached its accounts; the rest of a cut-short attempt never ran.
        if (midRun && index === 0) {
          cut.midRunBusy += 1
          cut.verifiedOnce = true
        }
        if (
          cut.deferrals > MAX_DEFERRALS ||
          cut.midRunBusy > MAX_MID_RUN_BUSY ||
          expired(entry, cut, now)
        ) {
          finish(key, cut, now)
          reasons.push(...stopped([entry], 'timeout'))
          return
        }
        cut.nextRetryAt = now + RETRY_MS
        cuts.set(key, cut)
        deferred.push(entry.trigger)
      })
      return { reasons, ...(deferred.length ? { deferred } : {}) }
    }
  }
}

/** Adds cuts that ended or wait to an attempt's result; a move keeps only reasons it didn't handle. */
export function withAgyDeferral(
  result: AutomaticAccountSwitchResult | undefined,
  ended: readonly AutomaticAccountSwitchSkip[],
  held: readonly AutomaticAccountSwitchCut[]
): AutomaticAccountSwitchResult | undefined {
  if (result && !('reasons' in result)) {
    const handled = new Set((result.handled ?? [result]).map((cut) => cut.id))
    const extra = ended.filter((skip) => !handled.has(skip.cut.id))
    return extra.length
      ? { ...result, skippedReasons: [...(result.skippedReasons ?? []), ...extra] }
      : result
  }
  const reasons = [...(result?.reasons ?? []), ...ended]
  const deferred = [...(result?.deferred ?? []), ...held]
  return reasons.length || deferred.length
    ? { reasons, ...(deferred.length ? { deferred } : {}) }
    : undefined
}

/** Starts an attempt: waiting cuts are held, cuts past a bound end, and the account service is
 *  checked before any account is read, so a wait makes no provider calls. */
export async function openAgyAttempt<E extends Entry>(
  service: { automaticSelectionBlock: () => Promise<AntigravityAutomaticSelectionBlock> },
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  entries: readonly E[],
  clock: () => number,
  unchanged: () => boolean
) {
  if (!entries.length || !unchanged()) {
    return { result: undefined }
  }
  const deferral = agySwitchDeferral(service, isCurrent)
  const { due, held, expired } = deferral.split(entries, clock())
  const settle = (result?: AutomaticAccountSwitchResult) =>
    withAgyDeferral(
      result,
      expired,
      held.map((e) => e.trigger)
    )
  if (!due.length) {
    return { result: settle() }
  }
  const block = await service.automaticSelectionBlock()
  if (!unchanged()) {
    return { result: settle() }
  }
  if (block) {
    return {
      result: settle(
        block === 'keychain'
          ? { reasons: deferral.stopped(due) }
          : deferral.defer(due, clock(), false)
      )
    }
  }
  let stop: 'busy' | 'keychain' | undefined
  return {
    due,
    settle,
    cacheOnly: (entry: E) => deferral.cacheOnly(entry),
    /** Whether a failed selection ends quietly; one stopped before it published ends the attempt. */
    swallows(error: unknown, unpublished: boolean) {
      stop =
        unpublished &&
        (error instanceof AntigravityAutomaticSelectionBlocked ||
          error instanceof AntigravityKeychainAccessError)
          ? 'keychain'
          : unpublished && error instanceof AntigravitySelectionSuperseded && error.busy
            ? 'busy'
            : undefined
      return stop !== undefined || error instanceof AntigravitySelectionSuperseded
    },
    /** A stopped selection leaves this cut and the ones after it undecided; earlier ones keep
     *  their reasons. */
    end(
      outcome: AutomaticAccountSwitchResult | undefined,
      entry: E,
      reasons: readonly AutomaticAccountSwitchSkip[]
    ) {
      if (outcome || !stop) {
        return settle(outcome)
      }
      const rest = due.slice(due.indexOf(entry))
      return settle(
        stop === 'keychain'
          ? { reasons: [...reasons, ...deferral.stopped(rest)] }
          : deferral.defer(rest, clock(), true, reasons)
      )
    }
  }
}

export async function saveLateAgyCooldowns(
  waiting: Parameters<typeof quotaCuts.queuedAgyChanges>[0],
  source: string,
  home: AutomaticAccountSwitchCut['home'],
  deps: {
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    now: () => number
  },
  scanned: Set<quotaCuts.QueuedCuts>
): Promise<void> {
  const deadline = deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
  while (scanned.size < waiting.size && deps.now() < deadline) {
    const settings = deps.settings()
    const now = deps.now()
    const { resets, walkUpdates } = quotaCuts.queuedAgyChanges(
      waiting,
      source,
      home,
      settings,
      now,
      scanned
    )
    if (!Object.keys(resets).length && !walkUpdates.length) {
      return
    }
    deps.saveState({
      ...(Object.keys(resets).length && {
        accountCooldowns: {
          ...settings.accountCooldowns,
          antigravity: { ...settings.accountCooldowns?.antigravity, ...resets }
        }
      }),
      ...(walkUpdates.length && {
        automaticAccountSwitchHandledCuts: {
          ...settings.automaticAccountSwitchHandledCuts,
          antigravity: mergeAutomaticAccountSwitchHandledCuts(
            readAutomaticAccountSwitchHandledCuts(settings, 'antigravity'),
            quotaCuts.agyWalkBatch(walkUpdates, source)
          )
        }
      })
    })
    await boundedSwitchAwait(deps.flushState(), deadline, deps.now)
  }
}
