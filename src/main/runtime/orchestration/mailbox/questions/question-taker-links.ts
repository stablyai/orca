export const TAKERS_LINKED_TO_SQL = `WITH RECURSIVE up(id, creator, for_id) AS (
         SELECT id, creator_dispatch_id, for_message_id FROM dispatch_contexts WHERE id = ?
         UNION SELECT NULL, NULL, ?
         UNION SELECT d.id, d.creator_dispatch_id, d.for_message_id
         FROM dispatch_contexts d JOIN up ON d.id = up.creator
       )
       SELECT b.taken_by FROM up JOIN bot_requests b ON b.message_id = up.for_id
       WHERE b.awaiting = 1
       UNION SELECT q.taken_by FROM up JOIN question_threads q ON q.message_id = up.for_id
       WHERE q.awaiting = 1
       UNION SELECT q.taken_by FROM up
       JOIN question_threads q ON q.awaiting = 1
       JOIN dispatch_contexts d ON d.id = up.id
       WHERE q.taken_by = 'terminal:' || d.assignee_handle
          OR q.taken_by = 'session:' || d.assignee_orca_session_id
          OR EXISTS (
            SELECT 1 FROM messages m
            WHERE m.id = q.message_id AND m.to_handle = 'dispatch:' || d.id
          )
          OR EXISTS (
            SELECT 1 FROM messages h
            JOIN message_dispatch_provenance p ON p.message_id = h.id
            WHERE h.thread_id = q.message_id AND p.dispatch_id = d.id
          )
       UNION SELECT r.taken_by FROM up JOIN remote_owned_questions r ON r.message_id = up.for_id
       WHERE r.awaiting = 1`
