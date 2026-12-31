import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'

/** Read in the launch's one boot batch, so Home's page starts loading before anything else is read. */
export const APP_PAGE_RECORD_KEY = 'orca:appPage:v1'

/** Launches a page may end without drawing before it is given up on: one can be the system closing the app. */
export const APP_PAGE_MAX_UNDRAWN_LAUNCHES = 2

const slotSchema = z.enum(['a', 'b'])
const buildSchema = z.string().regex(/^[a-f0-9]{64}$/)

const recordSchema = z.object({
  /** The slot the next launch opens; the other holds the page before it. Null once a page is given up on. */
  slot: slotSchema.nullable(),
  buildId: buildSchema.nullable(),
  /** Launches of `buildId` that have not drawn yet. */
  undrawn: z.number().int().nonnegative().catch(0),
  /** Whether `buildId` has ever drawn; one just put in place has not. */
  drawn: z.boolean().catch(false),
  /** The last page that did draw, still in the other slot. */
  previous: z.object({ slot: slotSchema, buildId: buildSchema }).nullable().catch(null),
  /** Builds this phone could not draw; never chosen again. */
  refused: z.array(buildSchema).max(8).catch([])
})
export type AppPageRecord = z.infer<typeof recordSchema>

export const NO_APP_PAGE: AppPageRecord = {
  slot: null,
  buildId: null,
  undrawn: 0,
  drawn: false,
  previous: null,
  refused: []
}

export function decodeAppPageRecord(raw: string | null): AppPageRecord {
  if (raw === null) {
    return NO_APP_PAGE
  }
  try {
    return recordSchema.safeParse(JSON.parse(raw)).data ?? NO_APP_PAGE
  } catch {
    return NO_APP_PAGE
  }
}

/** The page is not to be opened again: back to the one before it, else the app's own screen. */
export function withoutBuild(record: AppPageRecord, buildId: string): AppPageRecord {
  const refused = [...record.refused.filter((id) => id !== buildId), buildId].slice(-8)
  if (record.buildId !== buildId) {
    // A page that failed while a newer one waited is no way back from it.
    const previous = record.previous?.buildId === buildId ? null : record.previous
    return { ...record, previous, refused }
  }
  return {
    slot: record.previous?.slot ?? null,
    buildId: record.previous?.buildId ?? null,
    undrawn: 0,
    drawn: record.previous !== null,
    previous: null,
    refused
  }
}

/** The slot does not hold the build this names, as after a launch that ended mid-update: use the one before it. */
export function withoutSlot(record: AppPageRecord): AppPageRecord {
  return {
    slot: record.previous?.slot ?? null,
    buildId: record.previous?.buildId ?? null,
    undrawn: 0,
    drawn: record.previous !== null,
    previous: null,
    refused: record.refused
  }
}

/** What a launch opens: the page before this one once it has been asked to draw too often without doing so. */
export function recordForLaunch(record: AppPageRecord): AppPageRecord {
  return record.buildId !== null && record.undrawn >= APP_PAGE_MAX_UNDRAWN_LAUNCHES
    ? withoutBuild(record, record.buildId)
    : record
}

/** The page is in view and has yet to draw. */
export function recordAsked(record: AppPageRecord): AppPageRecord {
  return record.buildId === null ? record : { ...record, undrawn: record.undrawn + 1 }
}

/** Another screen covered the page before it drew, so nothing is known about it. */
export function recordNotAsked(record: AppPageRecord): AppPageRecord {
  return { ...record, undrawn: Math.max(0, record.undrawn - 1) }
}

export function recordDrawn(
  record: AppPageRecord,
  drawn: { slot: 'a' | 'b'; buildId: string } | null = null
): AppPageRecord {
  if (drawn === null || drawn.buildId === record.buildId) {
    return { ...record, undrawn: 0, drawn: true }
  }
  // A newer one was put in place before this drew: it can still be gone back to.
  return record.previous === null &&
    record.slot !== null &&
    record.slot !== drawn.slot &&
    !record.refused.includes(drawn.buildId)
    ? { ...record, previous: { slot: drawn.slot, buildId: drawn.buildId } }
    : record
}

/** Where a new page may be written: never over the one on screen, else never over the last that drew. */
export function slotToWrite(record: AppPageRecord, shown: 'a' | 'b' | null): 'a' | 'b' {
  const lastDrawn = record.drawn ? record.slot : (record.previous?.slot ?? record.slot)
  return (shown ?? lastDrawn) === 'a' ? 'b' : 'a'
}

/**
 * A page yet to draw has only `previous` behind it, in the slot a newer one would be written to. One on
 * screen counts before it was asked: under another screen it is not, and its own slot cannot be written.
 */
export function mustDrawFirst(record: AppPageRecord, shown: 'a' | 'b' | null): boolean {
  const waiting = record.undrawn > 0 || (!record.drawn && shown === record.slot)
  return record.previous !== null && waiting
}

/** `buildId` was written to `slot`. The page before it is kept for a way back only if it has drawn. */
export function recordInstalled(
  record: AppPageRecord,
  installed: { slot: 'a' | 'b'; buildId: string }
): AppPageRecord {
  return {
    ...installed,
    undrawn: 0,
    drawn: false,
    previous:
      record.slot !== null && record.buildId !== null && record.slot !== installed.slot
        ? record.drawn
          ? { slot: record.slot, buildId: record.buildId }
          : null
        : // Written over a page still waiting to be opened, so the way back is the one behind that.
          record.previous?.slot === installed.slot
          ? null
          : record.previous,
    refused: record.refused
  }
}

export function saveAppPageRecord(record: AppPageRecord): Promise<void> {
  return AsyncStorage.setItem(APP_PAGE_RECORD_KEY, JSON.stringify(record))
}
