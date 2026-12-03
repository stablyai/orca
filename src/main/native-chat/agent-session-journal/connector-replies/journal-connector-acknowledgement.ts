import type Database from '../../../sqlite/sync-database'
import type {
  JournalConnectorAcknowledgement,
  JournalConnectorReplyKey
} from '../../../../shared/agent-session/journal/journal-connector-reply'

export function updateJournalConnectorAcknowledgement(
  db: Database.Database,
  evidence: JournalConnectorAcknowledgement
): JournalConnectorReplyKey[] {
  const { sessionId, epoch } = evidence
  if ('refused' in evidence) {
    const release = db.prepare(`UPDATE journal_connector_replies
      SET acknowledgements=MAX(0,acknowledgements-1)
      WHERE account=? AND delivery_id=? AND session_id=? AND epoch=?
        AND outcome IS NULL AND acknowledgements>0`)
    for (const { account, deliveryId } of evidence.refused) {
      release.run(account, deliveryId, sessionId, epoch)
    }
    return []
  }
  const { externalId, turnItemId, openerKeys, messageRef } = evidence
  // Probe only directed, unsettled deliveries in this thread. An indexed dispatch receipt proves
  // a steer, so repeated actions never load the turn's transcript or its sends.
  return db
    .prepare(`UPDATE journal_connector_replies AS reply INDEXED BY journal_connector_replies_ack
      SET acknowledgements=COALESCE(acknowledgements,0)+1
      WHERE reply.session_id=? AND reply.epoch=? AND reply.external_id=? AND reply.source='slack'
        AND reply.outcome IS NULL AND reply.directed_slack_ref IS NOT NULL
        AND (? IS NULL OR reply.directed_slack_ref=?)
        AND ((reply.account,reply.delivery_id) IN (
          SELECT json_extract(value,'$.account'),json_extract(value,'$.deliveryId') FROM json_each(?)
        ) OR (reply.cut_turn_id IS NULL AND EXISTS (
          SELECT 1 FROM journal_submission_attempts AS send INDEXED BY journal_submission_head
          JOIN journal_items AS message
            ON message.session_id=send.session_id AND message.epoch=send.epoch AND message.item_id=send.item_id
          WHERE send.session_id=reply.session_id AND send.epoch=reply.epoch
            AND send.message_id=COALESCE(reply.ack_message_id,reply.message_id) AND send.current=1 AND send.steer_turn_item_id=?
            AND message.hidden=0 AND message.root=1
        )) OR (reply.cut_turn_id IS NULL AND reply.ack_message_id IS NULL AND EXISTS (
          -- A row saved before ack_message_id: its card's handed-over send, by admission family.
          SELECT 1 FROM journal_submission_attempts AS send INDEXED BY journal_submission_family
          JOIN journal_items AS message
            ON message.session_id=send.session_id AND message.epoch=send.epoch AND message.item_id=send.item_id
          WHERE send.session_id=reply.session_id AND send.epoch=reply.epoch
            AND send.admission_family_id=reply.message_id AND send.current=1 AND send.steer_turn_item_id=?
            AND message.hidden=0 AND message.root=1
        ))) RETURNING account,delivery_id`)
    .all(
      sessionId,
      epoch,
      externalId,
      messageRef ?? null,
      messageRef ?? null,
      JSON.stringify(openerKeys),
      turnItemId,
      turnItemId
    )
    .map((row) => ({ account: String(row.account), deliveryId: String(row.delivery_id) }))
}
