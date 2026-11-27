// What Orca continued on its own, and which cuts a person dismissed, kept beside the offers and
// written under the capsule's lock. A ledger, not journal counts: a continuation's send looks like
// a person's, and a run can die before its note.

import { dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { restartActivityWaitsOnPerson } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-activity'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { writeRecoveryFileDurable } from './agent-session-recovery-capsule-file'

const LEDGER_FILE = 'agent-session-recovery-automatic.json'
const MAX_LEDGER_BYTES = 1024 * 1024
export const AUTOMATIC_CONTINUATION_LIMIT = 3
export const AUTOMATIC_CONTINUATION_WINDOW_MS = 5 * 60_000
/** The launch that finds a cut, and once more the next: what the run after that leaves is manual. */
export const AUTOMATIC_TAKES_PER_CUT = 2
/** Long enough to remember a cut across a crash loop; a day-old cut is no longer automatic anyway. */
const TAKEN_RETENTION_MS = 24 * 60 * 60_000
const DISMISSED_LIMIT = 500

const ledgerSchema = lazyZodSchema(() =>
  z.object({
    taken: z.record(z.string(), z.array(z.object({ at: z.number(), work: z.string() }))),
    /** Older builds pass over offers here; carried through for them, no longer read. */
    passed: z.array(z.string()),
    dismissed: z.array(z.string()).default([])
  })
)

export type AutomaticRestartLedger = z.infer<typeof ledgerSchema>

const EMPTY: AutomaticRestartLedger = { taken: {}, passed: [], dismissed: [] }

function offerKey(marker: AgentSessionResumeMarker): string {
  return `${marker.sessionId}:${marker.teardownId}:${marker.recordedAt}`
}

function cutOf(marker: AgentSessionResumeMarker): string {
  return `${marker.work.kind}:${marker.work.id}`
}

function ledgerPath(capsulePath: string): string {
  return join(dirname(capsulePath), LEDGER_FILE)
}

/** A missing ledger is empty; null when it cannot be read, so nothing is taken automatically and
 *  nothing replaces it. */
export async function readAutomaticReservationLedger(
  capsulePath: string
): Promise<AutomaticRestartLedger | null> {
  return readLedger(capsulePath)
}

async function readLedger(capsulePath: string): Promise<AutomaticRestartLedger | null> {
  try {
    const { buffer } = await readNodeFileWithinLimit(ledgerPath(capsulePath), MAX_LEDGER_BYTES)
    return ledgerSchema.parse(JSON.parse(buffer.toString('utf8')))
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? EMPTY : null
  }
}

type TakenGroup = { sessionId: string; entries: AutomaticRestartLedger['taken'][string] }

/** One cut's takes together: they expire and are shed as one, so a cut never keeps part of its
 *  count (which would let it be taken again) while losing the rest. */
function takenGroups(taken: AutomaticRestartLedger['taken']): TakenGroup[] {
  const groups = new Map<string, TakenGroup>()
  for (const [sessionId, list] of Object.entries(taken)) {
    for (const entry of list) {
      const key = `${sessionId}\u0000${entry.work}`
      const group = groups.get(key) ?? { sessionId, entries: [] }
      group.entries.push(entry)
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}

const newestOf = (group: TakenGroup) => Math.max(...group.entries.map((entry) => entry.at))

function takenFrom(groups: readonly TakenGroup[]): AutomaticRestartLedger['taken'] {
  const taken: AutomaticRestartLedger['taken'] = {}
  for (const { sessionId, entries } of groups) {
    taken[sessionId] = [...(taken[sessionId] ?? []), ...entries]
  }
  return taken
}

/** Drops the oldest tenth of cuts; with `outsideWindowOnly`, never a cut taken inside the
 *  rate-limit window. A dropped cut has no takes left, so it falls back to the first-take rule. */
function dropOldestTaken(
  taken: AutomaticRestartLedger['taken'],
  outsideWindowOnly: boolean
): AutomaticRestartLedger['taken'] {
  const groups = takenGroups(taken).sort((a, b) => newestOf(a) - newestOf(b))
  const newest = Math.max(0, ...groups.map(newestOf))
  const droppable = outsideWindowOnly
    ? groups.filter((group) => newest - newestOf(group) > AUTOMATIC_CONTINUATION_WINDOW_MS)
    : groups
  const dropped = new Set(droppable.slice(0, Math.ceil(droppable.length / 10)))
  return takenFrom(groups.filter((group) => !dropped.has(group)))
}

/** Offer ids can be 512 characters; shed the least harmful records first until the file fits well inside its read limit. Entries still inside the rate-limit window go last, so a crash loop stays bounded. */
function fitLedgerToReadLimit(ledger: AutomaticRestartLedger): AutomaticRestartLedger {
  const fitted = { ...ledger }
  const exceeds = (limit: number): boolean => Buffer.byteLength(JSON.stringify(fitted)) > limit
  const tooLarge = (): boolean => exceeds(MAX_LEDGER_BYTES / 2)
  const oldTaken = (): boolean => {
    const groups = takenGroups(fitted.taken)
    const newest = Math.max(0, ...groups.map(newestOf))
    return groups.some((group) => newest - newestOf(group) > AUTOMATIC_CONTINUATION_WINDOW_MS)
  }
  while (tooLarge()) {
    if (oldTaken()) {
      fitted.taken = dropOldestTaken(fitted.taken, true)
    } else if (fitted.dismissed.length > 0) {
      fitted.dismissed = fitted.dismissed.slice(Math.ceil(fitted.dismissed.length / 10))
    } else if (fitted.passed.length > 0) {
      fitted.passed = fitted.passed.slice(Math.ceil(fitted.passed.length / 10))
    } else if (exceeds(MAX_LEDGER_BYTES) && Object.keys(fitted.taken).length > 0) {
      fitted.taken = dropOldestTaken(fitted.taken, false)
    } else {
      break
    }
  }
  return fitted
}

export function writeAutomaticRestartLedger(
  capsulePath: string,
  ledger: AutomaticRestartLedger
): Promise<void> {
  return writeRecoveryFileDurable(
    ledgerPath(capsulePath),
    JSON.stringify(fitLedgerToReadLimit(ledger))
  )
}

/** Orca first takes on its own a cut recorded since the run that just ended started
 *  (`recordedSince`), and takes a cut it already took once more, whenever it was recorded: a take
 *  counts as an attempt, not as done (an offer leaves the capsule once a continuation is accepted),
 *  and a repeat is harmless (the prompt tells the agent to stop if it already continued). Only a cut
 *  whose agent was proven to have exited, that no person is being asked about, while Orca took fewer
 *  than three of this chat's cuts in five minutes. A take whose history the ledger dropped (after a
 *  day, or under size pressure) falls back to the first-take rule: an old cut stays manual. */
export function automaticallyContinuable(
  ledger: AutomaticRestartLedger,
  marker: AgentSessionResumeMarker,
  now: number,
  recordedSince = Number.NEGATIVE_INFINITY
): boolean {
  const taken = ledger.taken[marker.sessionId] ?? []
  const ofCut = taken.filter((entry) => entry.work === cutOf(marker))
  // A cut's takes expire together, with its newest.
  const takesOfCut = ofCut.some((entry) => now - entry.at <= TAKEN_RETENTION_MS) ? ofCut.length : 0
  return (
    (takesOfCut > 0 || marker.recordedAt >= recordedSince) &&
    takesOfCut < AUTOMATIC_TAKES_PER_CUT &&
    marker.exitUnproven !== true &&
    !restartActivityWaitsOnPerson(marker.activity) &&
    taken.filter((entry) => now - entry.at <= AUTOMATIC_CONTINUATION_WINDOW_MS).length <
      AUTOMATIC_CONTINUATION_LIMIT
  )
}

/** Records one automatic take of each marker's cut. A cut's takes are kept while its newest is
 *  inside the retention, and expire together. */
export function recordAutomaticContinuations(
  ledger: AutomaticRestartLedger,
  markers: readonly AgentSessionResumeMarker[],
  now: number
): AutomaticRestartLedger {
  const live = takenGroups(ledger.taken).filter(
    (group) => now - newestOf(group) <= TAKEN_RETENTION_MS
  )
  const taken = takenFrom(live)
  for (const marker of markers) {
    taken[marker.sessionId] = [...(taken[marker.sessionId] ?? []), { at: now, work: cutOf(marker) }]
  }
  return { ...ledger, taken }
}

/** Call under the capsule's lock: counts one take of this cut, at the moment its continuation is
 *  about to be sent. An unreadable ledger takes nothing (and nothing was reserved automatically). */
export async function recordAutomaticTake(
  capsulePath: string,
  marker: AgentSessionResumeMarker,
  now: number
): Promise<void> {
  const ledger = await readAutomaticReservationLedger(capsulePath)
  if (ledger) {
    await writeAutomaticRestartLedger(
      capsulePath,
      recordAutomaticContinuations(ledger, [marker], now)
    )
  }
}

/** A crash cut is read again while its chat stays held, giving the same offer; a dismissed one stays gone. */
export function dismissedOffer(
  ledger: AutomaticRestartLedger,
  marker: AgentSessionResumeMarker
): boolean {
  return ledger.dismissed.includes(offerKey(marker))
}

/** Call under the capsule's lock. An unreadable ledger is left as it is: replacing it would forget
 *  what Orca already continued on its own. */
export async function recordDismissedOffers(
  capsulePath: string,
  markers: readonly AgentSessionResumeMarker[]
): Promise<void> {
  const ledger = await readAutomaticReservationLedger(capsulePath)
  if (!ledger) {
    return
  }
  const keys = markers.map(offerKey)
  const kept = ledger.dismissed.filter((key) => !keys.includes(key))
  await writeAutomaticRestartLedger(capsulePath, {
    ...ledger,
    dismissed: [...kept, ...keys].slice(-DISMISSED_LIMIT)
  })
}
