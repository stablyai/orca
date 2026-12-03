// Hotel mail: mail this host stores after the stream opens, each party located where this host knows it.
import {
  boundHotelMailText,
  HOTEL_MAIL_BODY_MAX_CHARS,
  HOTEL_MAIL_SUBJECT_MAX_CHARS,
  type HotelMailParty,
  type HotelMailTrafficFrame
} from '../../../../shared/orchestration/hotel/hotel-mail-traffic'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { MessageRow } from '../db/orchestration-records'
import { getMessagesByIds } from '../db/messages/messages-by-id'
import { locateOrchestrationParty } from '../addressing/orchestration-party-location'
import { readAgentSessionRecordStore } from '../addressing/session-lineage/structured-session-lineage'
import type { CrewChanges } from '../crew/crew-changes'
import { mailboxOwnerPane } from '../mailbox/routing/mailbox-owner-pane'
import { isPeerCoordinatorAddress } from '../addressing/orchestration-caller-identity'

/** Per wake: a burst past this is read on the next wake, never dropped. */
const MESSAGES_PER_READ = 200
/** While this host has no database open, or a write is mid-transaction, look again this often. */
const DB_RETRY_MS = 500

export type HotelMailTrafficHost = {
  getOrchestrationDb: () => OrchestrationDb | null
  orchestrationDbChanges: Pick<CrewChanges, 'subscribe'>
  getTerminalPaneKey: (handle: string) => string | null
  getTerminalHandleForPaneKey: (paneKey: string) => string | null
}

function latestSequence(db: OrchestrationDb): number {
  const row: unknown = db.db.prepare('SELECT MAX(sequence) AS sequence FROM messages').get()
  return row && typeof row === 'object' && 'sequence' in row && typeof row.sequence === 'number'
    ? row.sequence
    : 0
}

function isSequencedId(row: unknown): row is { id: string; sequence: number } {
  return (
    typeof row === 'object' &&
    row !== null &&
    'id' in row &&
    typeof row.id === 'string' &&
    'sequence' in row &&
    typeof row.sequence === 'number'
  )
}

/** The next page of mail after `sequence`, in order, read through the store's own message reader. */
function messagesAfter(db: OrchestrationDb, sequence: number): MessageRow[] {
  const page: unknown[] = db.db
    .prepare(
      `SELECT id, sequence FROM messages
       WHERE sequence > ? AND type != 'heartbeat'
       ORDER BY sequence LIMIT ${MESSAGES_PER_READ}`
    )
    .all(sequence)
  const ids = page.filter(isSequencedId)
  const byId = getMessagesByIds(
    db,
    ids.map((row) => row.id)
  )
  return ids.flatMap((row) => byId.get(row.id) ?? [])
}

function partyOf(
  address: string,
  messageId: string,
  db: OrchestrationDb,
  host: HotelMailTrafficHost,
  records: ReturnType<typeof readAgentSessionRecordStore>
): HotelMailParty {
  // A paired Orca coordinating a Run here is on that other computer, never on this one.
  if (isPeerCoordinatorAddress(address)) {
    return { address, elsewhere: true }
  }
  // A Run's mailbox is its coordinator's: the pane it was recorded under, where that pane still runs.
  if (address.startsWith('run:')) {
    const paneKey = mailboxOwnerPane(db, address)
    const handle = paneKey ? host.getTerminalHandleForPaneKey(paneKey) : null
    return paneKey && handle
      ? { address, location: { kind: 'terminal', handle, paneKey } }
      : { address }
  }
  try {
    const located = locateOrchestrationParty(
      address,
      {
        db,
        records,
        terminalPaneKey: host.getTerminalPaneKey,
        terminalHandleForPaneKey: host.getTerminalHandleForPaneKey
      },
      [messageId]
    )
    const location = located.location
    if (location?.kind === 'chat') {
      return { address, location }
    }
    if (location?.kind === 'terminal' && !location.environmentId) {
      const paneKey = host.getTerminalPaneKey(location.handle) ?? undefined
      return { address, location: { kind: 'terminal', handle: location.handle, paneKey } }
    }
    // A handle another server issued is that server's to place; say which server and handle.
    if (location?.kind === 'terminal' && location.environmentId) {
      return {
        address,
        elsewhere: true,
        remote: { environmentId: location.environmentId, handle: location.handle }
      }
    }
    return located.pairedServer
      ? { address, elsewhere: true, remote: { environmentId: located.pairedServer } }
      : { address }
  } catch {
    // An address this host cannot resolve is shown by its stored spelling only.
    return { address }
  }
}

/** Emits `ready` once this host's mail cursor is taken, then each message stored after it; returns
 *  the stop. Until a database is open and between writes, nothing is claimed observed. */
export function subscribeHotelMailTraffic(
  host: HotelMailTrafficHost,
  emit: (frame: HotelMailTrafficFrame) => void
): () => void {
  let stopped = false
  let cursor: number | null = null
  let cursorDb: OrchestrationDb | null = null
  let queued = false
  let retry: ReturnType<typeof setTimeout> | null = null
  const read = (): void => {
    queued = false
    if (stopped) {
      return
    }
    const db = host.getOrchestrationDb()
    // No database yet, or a writer's commit has not landed: look again shortly.
    if (!db || db.db.isTransaction) {
      retry ??= setTimeout(() => {
        retry = null
        read()
      }, DB_RETRY_MS)
      return
    }
    // A first or rebound database starts at its newest mail: what it already held is history.
    if (cursor === null || cursorDb !== db) {
      const first = cursor === null
      cursor = latestSequence(db)
      cursorDb = db
      if (first) {
        // Only now is everything stored from here on certain to be sent.
        emit({ type: 'ready' })
      }
      return
    }
    const rows = messagesAfter(db, cursor)
    const records = rows.length > 0 ? readAgentSessionRecordStore() : null
    for (const row of rows) {
      cursor = row.sequence
      const subject = boundHotelMailText(row.subject, HOTEL_MAIL_SUBJECT_MAX_CHARS)
      const body = boundHotelMailText(row.body, HOTEL_MAIL_BODY_MAX_CHARS)
      emit({
        type: 'message',
        message: {
          id: row.id,
          sequence: row.sequence,
          type: row.type,
          from: partyOf(row.from_handle, row.id, db, host, records),
          to: partyOf(row.to_handle, row.id, db, host, records),
          subject: subject.text,
          body: body.text,
          ...(body.cut ? { truncated: true as const } : {}),
          storedAt: row.created_at
        }
      })
    }
    if (rows.length === MESSAGES_PER_READ) {
      schedule()
    }
  }
  function schedule(): void {
    if (!queued && !stopped) {
      queued = true
      setTimeout(read, 0)
    }
  }
  const unsubscribe = host.orchestrationDbChanges.subscribe((facets) => {
    if (facets.has('traffic') || facets.has('topology')) {
      schedule()
    }
  })
  const stop = (): void => {
    stopped = true
    if (retry) {
      clearTimeout(retry)
    }
    unsubscribe()
  }
  try {
    read()
  } catch (error) {
    // A stream that failed to start leaves nothing listening.
    stop()
    throw error
  }
  return stop
}
