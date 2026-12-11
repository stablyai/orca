import { asRecord } from '../../ai-vault/parsing/session-record-fields'

/** Paginated completed items own visible messages; response tools retain their legacy format. */
export function isCodexVisibleHistoryRecord(
  record: Record<string, unknown> | null,
  paginated: boolean
): boolean {
  const payload = asRecord(record?.payload)
  return (
    !paginated ||
    !(
      (record?.type === 'response_item' &&
        (payload?.type === 'message' || payload?.type === 'reasoning')) ||
      (record?.type === 'event_msg' &&
        (payload?.type === 'user_message' || payload?.type === 'agent_message'))
    )
  )
}
