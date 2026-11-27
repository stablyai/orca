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
const AUTOMATIC_OFFER_MAX_AGE_MS = 30 * 60_000
/** Preserve recent takes for builds that use them to recognize previously attempted cuts. */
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

function takenEntries(taken: AutomaticRestartLedger['taken']) {
  return Object.entries(taken).flatMap(([sessionId, entries]) =>
    entries.map((entry) => ({ sessionId, entry }))
  )
}

/** Prefer pruning entries that no longer count toward the rate limit. */
function dropOldestTaken(
  taken: AutomaticRestartLedger['taken'],
  outsideWindowOnly: boolean
): AutomaticRestartLedger['taken'] {
  const entries = takenEntries(taken).sort((a, b) => a.entry.at - b.entry.at)
  const newest = entries.at(-1)?.entry.at ?? 0
  const droppable = outsideWindowOnly
    ? entries.filter(({ entry }) => newest - entry.at > AUTOMATIC_CONTINUATION_WINDOW_MS)
    : entries
  const dropped = new Set(droppable.slice(0, Math.ceil(droppable.length / 10)))
  const kept: AutomaticRestartLedger['taken'] = {}
  for (const item of entries) {
    if (!dropped.has(item)) {
      const sessionEntries = (kept[item.sessionId] ??= [])
      sessionEntries.push(item.entry)
    }
  }
  return kept
}

/** Offer ids can be 512 characters; shed the least harmful records first until the file fits well inside its read limit. Entries still inside the rate-limit window go last, so a crash loop stays bounded. */
function fitLedgerToReadLimit(ledger: AutomaticRestartLedger): AutomaticRestartLedger {
  const fitted = { ...ledger }
  const exceeds = (limit: number): boolean => Buffer.byteLength(JSON.stringify(fitted)) > limit
  const tooLarge = (): boolean => exceeds(MAX_LEDGER_BYTES / 2)
  const oldTaken = (): boolean => {
    const entries = takenEntries(fitted.taken)
    const newest = entries.reduce((latest, { entry }) => Math.max(latest, entry.at), 0)
    return entries.some(({ entry }) => newest - entry.at > AUTOMATIC_CONTINUATION_WINDOW_MS)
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

export function withinAutomaticResumeWindow(
  marker: AgentSessionResumeMarker,
  now: number
): boolean {
  const age = now - marker.recordedAt
  return age >= 0 && age <= AUTOMATIC_OFFER_MAX_AGE_MS
}

/** Older offers remain available to manual Resume. Takes only throttle sends for a chat. */
export function automaticallyContinuable(
  ledger: AutomaticRestartLedger,
  marker: AgentSessionResumeMarker,
  now: number
): boolean {
  const taken = ledger.taken[marker.sessionId] ?? []
  return (
    withinAutomaticResumeWindow(marker, now) &&
    marker.exitUnproven !== true &&
    !restartActivityWaitsOnPerson(marker.activity) &&
    taken.filter((entry) => now - entry.at <= AUTOMATIC_CONTINUATION_WINDOW_MS).length <
      AUTOMATIC_CONTINUATION_LIMIT
  )
}

function ledgerWithTake(
  ledger: AutomaticRestartLedger,
  marker: AgentSessionResumeMarker,
  now: number
): AutomaticRestartLedger {
  const taken: AutomaticRestartLedger['taken'] = {}
  for (const [sessionId, entries] of Object.entries(ledger.taken)) {
    const kept = entries.filter((entry) => now - entry.at <= TAKEN_RETENTION_MS)
    if (kept.length > 0) {
      taken[sessionId] = kept
    }
  }
  taken[marker.sessionId] = [...(taken[marker.sessionId] ?? []), { at: now, work: cutOf(marker) }]
  return { ...ledger, taken }
}

/** Count a send attempt under the capsule lock; preserve an unreadable ledger. */
export async function recordAutomaticTake(
  capsulePath: string,
  marker: AgentSessionResumeMarker,
  now: number
): Promise<void> {
  const ledger = await readAutomaticReservationLedger(capsulePath)
  if (ledger) {
    await writeAutomaticRestartLedger(capsulePath, ledgerWithTake(ledger, marker, now))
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
