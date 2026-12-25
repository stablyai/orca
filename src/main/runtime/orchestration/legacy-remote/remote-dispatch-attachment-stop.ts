import { notifyCrewAfter } from '../crew/crew-mutation-notifications'
import { OrchestrationStore } from '../db/orchestration-store'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import { OrchestrationError } from '../orchestration-error'
import {
  paneKeyMatchSuffix,
  REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL
} from '../db/pane-key-match'
import type { OrchestrationDb } from '../db/orchestration-db'
import { potentiallyLiveRemoteAttachmentSql } from '../db/federation/remote-attachment-liveness'
import { REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST } from '../db/row-column-lists'
import { refuseStopWhileKeptOpen } from '../db/worker-terminal/worker-terminal-user-keep'

function findRemoteAttachmentForPane(
  db: OrchestrationDb,
  paneKey: string,
  stateFilter: string
): RemoteDispatchAttachmentRow | undefined {
  if (!parsePaneKey(paneKey)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
    return db.db
      .prepare(
        `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments
         WHERE ${stateFilter} pane_key = ?
         ORDER BY rowid DESC LIMIT 1`
      )
      .get(paneKey) as RemoteDispatchAttachmentRow | undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
  return db.db
    .prepare(
      `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments
       WHERE ${stateFilter} pane_key IS NOT NULL
         AND instr(pane_key, ':') > 1
         AND ${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL} = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(paneKeyMatchSuffix(paneKey)) as RemoteDispatchAttachmentRow | undefined
}

export class RemoteAttachmentStopStore extends OrchestrationStore {
  beginRemoteAttachmentStop(dispatchId: string): RemoteDispatchAttachmentRow {
    return notifyCrewAfter(this.orchestration, 'beginRemoteAttachmentStop', dispatchId, () => {
      const attachment =
        this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
      if (!attachment) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Remote Dispatch ${dispatchId} was not found.`
        )
      }
      if (['succeeded', 'failed', 'stopped', 'abandoned'].includes(attachment.state)) {
        return attachment
      }
      // Enforced here, on the worker's own host, so a coordinator of any version is refused.
      refuseStopWhileKeptOpen(this.orchestration, dispatchId)
      if (!['ready', 'start_unknown', 'stop_unknown'].includes(attachment.state)) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Remote Dispatch ${dispatchId} cannot stop from ${attachment.state}.`
        )
      }
      this.db
        .prepare(
          `UPDATE remote_dispatch_attachments
       SET state = 'stopping', stage = 'stop_requested', capability_hash = NULL,
           updated_at = datetime('now')
       WHERE dispatch_id = ? AND state IN ('ready', 'start_unknown', 'stop_unknown')`
        )
        .run(dispatchId)
      return this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
        dispatchId
      ) as RemoteDispatchAttachmentRow
    })
  }

  settleRemoteAttachmentStop(dispatchId: string): RemoteDispatchAttachmentRow {
    return notifyCrewAfter(this.orchestration, 'settleRemoteAttachmentStop', dispatchId, () => {
      this.db
        .prepare(
          `UPDATE remote_dispatch_attachments
       SET state = 'stopped', stage = 'process_stopped', updated_at = datetime('now')
       WHERE dispatch_id = ? AND state = 'stopping'`
        )
        .run(dispatchId)
      return this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
        dispatchId
      ) as RemoteDispatchAttachmentRow
    })
  }

  markRemoteAttachmentStopUnknown(dispatchId: string, reason: string): RemoteDispatchAttachmentRow {
    return notifyCrewAfter(
      this.orchestration,
      'markRemoteAttachmentStopUnknown',
      dispatchId,
      () => {
        this.db
          .prepare(
            `UPDATE remote_dispatch_attachments
       SET state = 'stop_unknown', stage = 'stop_outcome_unknown', last_error = ?,
           updated_at = datetime('now')
       WHERE dispatch_id = ? AND state = 'stopping'`
          )
          .run(reason, dispatchId)
        return this.orchestration.remoteAttachments.getRemoteDispatchAttachment(
          dispatchId
        ) as RemoteDispatchAttachmentRow
      }
    )
  }

  findActiveRemoteAttachmentForPane(paneKey: string): RemoteDispatchAttachmentRow | undefined {
    return findRemoteAttachmentForPane(
      this.orchestration,
      paneKey,
      `${potentiallyLiveRemoteAttachmentSql()} AND`
    )
  }

  /** The newest remote Dispatch this pane ran, finished or not. */
  findLatestRemoteAttachmentForPane(paneKey: string): RemoteDispatchAttachmentRow | undefined {
    return findRemoteAttachmentForPane(this.orchestration, paneKey, '')
  }

  /** The newest remote Dispatch recorded for this exact terminal handle, finished or not. */
  findLatestRemoteAttachmentForTerminal(
    terminalHandle: string
  ): RemoteDispatchAttachmentRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The schema-pinned attachment projection returns RemoteDispatchAttachmentRow rows; the adapter exposes unknown.
    return this.db
      .prepare(
        `SELECT ${REMOTE_DISPATCH_ATTACHMENT_COLUMN_LIST} FROM remote_dispatch_attachments
       WHERE terminal_handle = ? ORDER BY rowid DESC LIMIT 1`
      )
      .get(terminalHandle) as RemoteDispatchAttachmentRow | undefined
  }

  /**
   * The Dispatches still working for this exact terminal handle, local and federated. Two per store are
   * enough to tell one working owner from several.
   */
  findWorkingDispatchesForTerminal(terminalHandle: string): { local: string[]; remote: string[] } {
    const ids = (sql: string): string[] =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both statements select only the id column.
      (this.db.prepare(sql).all(terminalHandle) as { id: string }[]).map((row) => row.id)
    return {
      local: ids(
        `SELECT id FROM dispatch_contexts
       WHERE assignee_handle = ? AND status IN ('pending', 'dispatched') LIMIT 2`
      ),
      remote: ids(
        `SELECT dispatch_id AS id FROM remote_dispatch_attachments
       WHERE terminal_handle = ? AND ${potentiallyLiveRemoteAttachmentSql()} LIMIT 2`
      )
    }
  }
}
