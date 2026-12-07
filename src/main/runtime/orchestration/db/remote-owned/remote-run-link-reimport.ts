import { OrchestrationError } from '../../orchestration-error'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import type { OrchestrationDb } from '../orchestration-db'
import { getRemoteRunLink, type RemoteRunLinkRow } from './remote-run-links'

/** What a by-hand move of a link's import position did. */
export type RemoteRunLinkMove = {
  conversationId: string
  runId: string
  previousSequence: number
  sequence: number
  clearedError: string | null
}

function openLink(db: OrchestrationDb, conversationId: string): RemoteRunLinkRow {
  const link = getRemoteRunLink(db, conversationId)
  if (!link || link.state !== 'open') {
    throw new OrchestrationError(
      'invalid_argument',
      link
        ? `The queue of Run ${link.run_id} is ${link.state === 'closed' ? 'closed' : 'being cancelled'} here; only an open queue can be skipped or re-imported.`
        : `No queue from a paired server is linked to ${conversationId}.`
    )
  }
  return link
}

function moveTo(db: OrchestrationDb, link: RemoteRunLinkRow, sequence: number): RemoteRunLinkMove {
  db.db
    .prepare(
      `UPDATE remote_run_links SET last_imported_sequence = ?, last_error = NULL
       WHERE conversation_id = ?`
    )
    .run(sequence, link.conversation_id)
  return {
    conversationId: link.conversation_id,
    runId: link.run_id,
    previousSequence: link.last_imported_sequence,
    sequence,
    clearedError: link.last_error
  }
}

/** Recorded where the Run's coordinator reads, so a skipped or replayed item never passes unseen. */
export function noteRemoteRunLinkMove(
  db: OrchestrationDb,
  move: RemoteRunLinkMove,
  serverName: string,
  note: { subject: string; body: string }
): void {
  db.insertMessage({
    from: serverName,
    to: `run:${move.runId}`,
    subject: note.subject,
    body: move.clearedError
      ? `${note.body} The import had stopped with: ${move.clearedError}`
      : note.body,
    type: 'status',
    runId: move.runId
  })
}

/**
 * Passes over items of an open link's queue that this Orca cannot import: the import position
 * moves to `sequence`, so the next pull acknowledges them and the queue moves on. Only by an
 * explicit command, and recorded in the Run's mailbox.
 */
export function skipRemoteRunLinkItem(
  db: OrchestrationDb,
  conversationId: string,
  sequence: number,
  serverName: string
): RemoteRunLinkMove {
  return runLifecycleWriteTransaction(db.db, 'skip_remote_run_link_item', () => {
    const link = openLink(db, conversationId)
    if (sequence <= link.last_imported_sequence) {
      throw new OrchestrationError(
        'invalid_argument',
        `Item ${sequence} of Run ${link.run_id}'s queue was already imported here (through ${link.last_imported_sequence}).`
      )
    }
    const move = moveTo(db, link, sequence)
    noteRemoteRunLinkMove(db, move, serverName, {
      subject: `Skipped queue items from ${serverName} by hand`,
      body: `Items ${move.previousSequence + 1} to ${sequence} of this Run's queue from ${serverName} were skipped here by orca orchestration worker-reimport --skip; nothing they carried was imported.`
    })
    return move
  })
}

/**
 * Moves an open link's import position back, before the server is asked to send its items again
 * from there, so a pull that races the replay never takes them as already imported. Re-importing
 * an item is safe: mail already filed here is not filed twice, and states land in their order.
 */
export function rewindRemoteRunLink(
  db: OrchestrationDb,
  conversationId: string,
  after: number | undefined
): RemoteRunLinkMove {
  return runLifecycleWriteTransaction(db.db, 'rewind_remote_run_link', () => {
    const link = openLink(db, conversationId)
    // Moving forward passes over items unread, which only --skip does.
    if (after !== undefined && after > link.last_imported_sequence) {
      throw new OrchestrationError(
        'invalid_argument',
        `Run ${link.run_id}'s queue was imported here only through ${link.last_imported_sequence}, so it cannot be re-imported after ${after}. Pass a --from at or before ${link.last_imported_sequence}, or --skip to pass over items.`
      )
    }
    return moveTo(db, link, after ?? link.last_imported_sequence)
  })
}

/** The server refused the replay: the link reads on from where it was, as if nothing was asked.
 *  The cleared error comes back only while nothing was imported or failed since the rewind. */
export function restoreRemoteRunLinkPosition(db: OrchestrationDb, move: RemoteRunLinkMove): void {
  db.db
    .prepare(
      `UPDATE remote_run_links SET last_imported_sequence = MAX(last_imported_sequence, ?1),
         last_error = CASE WHEN last_error IS NULL AND last_imported_sequence = ?2 THEN ?3
           ELSE last_error END
       WHERE conversation_id = ?4`
    )
    .run(move.previousSequence, move.sequence, move.clearedError, move.conversationId)
}

/** The replay has no clear answer: the rewound position stands, but the cleared error comes back
 *  while nothing was imported or failed since the rewind, so the import warning still shows. */
export function restoreRemoteRunLinkError(db: OrchestrationDb, move: RemoteRunLinkMove): void {
  db.db
    .prepare(
      `UPDATE remote_run_links SET last_error = ?1
       WHERE conversation_id = ?2 AND last_error IS NULL AND last_imported_sequence = ?3`
    )
    .run(move.clearedError, move.conversationId, move.sequence)
}
