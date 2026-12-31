import { shortHash } from './short-hash'

const ALLOW_REASON_MAIL_PREFIX = 'msg_allow_reason_'

/** Only allow reasons use this id, so the retire trigger never touches a deny reason. */
export function allowReasonMailId(dispatchId: string, approvalId: string): string {
  return `${ALLOW_REASON_MAIL_PREFIX}${shortHash([dispatchId, approvalId])}`
}

// Settlement and mail retirement commit together, before any follow-up claims the inbox.
export const RETIRE_ALLOW_REASON_MAIL_TRIGGER_SQL = `
  CREATE TRIGGER IF NOT EXISTS retire_allow_reason_mail_on_dispatch_end
  AFTER UPDATE OF status ON dispatch_contexts
  WHEN OLD.status = 'dispatched' AND NEW.status <> 'dispatched'
  BEGIN
    UPDATE messages
    SET delivery_contract = 'audit_only'
    WHERE to_handle = 'dispatch:' || NEW.id AND read = 0
      AND delivery_contract = 'current_delivery' AND id GLOB '${ALLOW_REASON_MAIL_PREFIX}*';
  END;
`
