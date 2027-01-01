const SESSION_ID = (resource: string): string =>
  `CASE WHEN json_valid(${resource}.resume_session)
     THEN json_extract(${resource}.resume_session, '$.providerSession.id') END`

/** Whether a follow-up reopened the earlier Dispatch's conversation in a new terminal: both
 *  terminals name one provider session. The link alone proves nothing, as a follow-up can start fresh. */
export const reopenedSessionSql = (earlierId: string, laterId: string): string => `EXISTS (
  SELECT 1 FROM worker_terminal_resources earlier_terminal, worker_terminal_resources later_terminal
   WHERE (earlier_terminal.owner_dispatch_id = ${earlierId}
       OR earlier_terminal.origin_dispatch_id = ${earlierId})
     AND (later_terminal.owner_dispatch_id = ${laterId}
       OR later_terminal.origin_dispatch_id = ${laterId})
     AND ${SESSION_ID('earlier_terminal')} = ${SESSION_ID('later_terminal')}
)`
