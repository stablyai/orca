/** A question is held by its Run coordinator, or by the parent worker Dispatch the question was addressed to while that Dispatch is open. */
import { currentRunCoordinatorAddressesSql } from '../../../../orchestration/db/runs/run-coordinator-orca-session'

const COORDINATOR_ADDRESSES = currentRunCoordinatorAddressesSql('r')

export const COORDINATOR_HOLDS = `SELECT 1 FROM question_threads q
  JOIN messages asked ON asked.id = q.message_id
  JOIN runs r ON r.id = q.run_id
  WHERE q.message_id = ?1 AND (
    (asked.to_handle = 'run:' || r.id AND (
      EXISTS (SELECT 1 FROM messages sent
        WHERE sent.thread_id = q.message_id AND sent.to_handle = 'dispatch:' || q.dispatch_id
          AND sent.type <> 'question' AND sent.from_handle IN ${COORDINATOR_ADDRESSES})
      OR EXISTS (SELECT 1 FROM federation_relay_items sent
        WHERE sent.dispatch_id = q.dispatch_id AND sent.direction = 'to_worker'
          AND sent.kind = 'control_message' AND json_valid(sent.payload)
          AND json_extract(sent.payload, '$.threadId') = q.message_id
          AND json_extract(sent.payload, '$.type') <> 'question'
          AND json_extract(sent.payload, '$.from') IN ${COORDINATOR_ADDRESSES})))
    OR EXISTS (SELECT 1 FROM messages sent
      JOIN dispatch_contexts parent ON asked.to_handle = 'dispatch:' || parent.id
      WHERE sent.thread_id = q.message_id AND sent.to_handle = 'dispatch:' || q.dispatch_id
        AND sent.type <> 'question'
        AND parent.run_id = q.run_id
        AND (
          parent.assignee_handle = sent.from_handle
          OR EXISTS (
            SELECT 1 FROM message_dispatch_provenance p
            WHERE p.message_id = sent.id AND p.dispatch_id = parent.id
          )
        )
        AND parent.status IN ('pending', 'dispatched')))`
