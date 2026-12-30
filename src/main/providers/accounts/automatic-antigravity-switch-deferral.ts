import {
  AntigravityAutomaticSelectionBlocked,
  AntigravitySelectionSuperseded,
  type AntigravityAutomaticSelectionBlock as Block,
  type AntigravitySelectionKind as Kind
} from '../../antigravity/credentials/native-account-selection-commit'
import { AntigravityKeychainAccessError } from '../../antigravity/credentials/native-macos-credentials'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip
} from './automatic-switch-adapter'

import type { AccountSwitchSettings, AccountSwitchStatePatch } from './automatic-account-switch'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import { boundedSwitchAwait, SWITCH_LOCAL_OP_TIMEOUT_MS } from './automatic-switch-onward'
import { nextManagedSwitchState } from './automatic-switch-source-recording'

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
export const isTerminal = ({ trigger: t }: Pick<Entry, 'trigger'>) =>
  !t.record && t.subject?.kind === 'terminal'
const couldNotCheck = (trigger: AutomaticAccountSwitchCut): AutomaticAccountSwitchSkip => ({
  cut: trigger,
  reason: 'could-not-check'
})

export function agySwitchDeferral(
  service: object,
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean
) {
  const provider: ProviderState = states.get(service) ?? { cuts: new Map(), busyUntil: 0 }
  states.set(service, provider)
  const { cuts } = provider
  /** A note would repeat an onward hop's own, and a chat that moved on needs none. */
  const stopped = (entries: readonly Entry[], timedOut = false) =>
    entries
      .filter(({ trigger }) => !trigger.onward && isCurrent(trigger))
      .map(({ trigger }) => {
        const skip = couldNotCheck(trigger)
        if (timedOut) {
          skip.timedOut = true
        }
        return skip
      })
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
      return { due, held, expired: stopped(ended, true) }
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
          reasons.push(...stopped([entry], true))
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
  service: { automaticSelectionBlock: (kind?: Kind) => Promise<Block> },
  isCurrent: (cut: AutomaticAccountSwitchCut) => boolean,
  entries: readonly E[],
  clock: () => number,
  unchanged: () => boolean
) {
  if (!entries.length || !unchanged()) {
    return { result: undefined }
  }
  const deferral = agySwitchDeferral(service, isCurrent)
  const split = deferral.split(entries, clock())
  let [due, expired, held] = [split.due, [...split.expired], split.held.map((e) => e.trigger)]
  const settle = (result?: AutomaticAccountSwitchResult) => withAgyDeferral(result, expired, held)
  if (!due.length) {
    return { result: settle() }
  }
  const [terminals, chats] = [due.filter(isTerminal), due.filter((e) => !isTerminal(e))]
  let block = await service.automaticSelectionBlock(chats.length ? 'chat' : 'terminal')
  if (block === 'busy' && chats.length && terminals.length && unchanged()) {
    block = await service.automaticSelectionBlock('terminal')
    if (!block && unchanged()) {
      const deferred = deferral.defer(chats, clock(), false)
      expired.push(...deferred.reasons)
      held.push(...(deferred.deferred ?? []))
      due = terminals
    }
  }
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
    blocked: () => stop !== undefined,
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
    const { cooldowns, walkUpdates } = quotaCuts.queuedAgyChanges(
      waiting,
      source,
      home,
      settings,
      now,
      scanned
    )
    const hasCooldowns =
      Object.keys(cooldowns.explicit).length > 0 || Object.keys(cooldowns.guessed).length > 0
    if (!hasCooldowns && !walkUpdates.length) {
      return
    }
    deps.saveState(
      nextManagedSwitchState(
        settings,
        'antigravity',
        cooldowns,
        quotaCuts.agyWalkBatch(walkUpdates, source),
        now
      )
    )
    await boundedSwitchAwait(deps.flushState(), deadline, deps.now)
  }
}
