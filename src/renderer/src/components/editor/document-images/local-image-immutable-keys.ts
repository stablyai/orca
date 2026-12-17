import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'

/** Committed chat attachments never change, so a re-read on focus would only download them again. */
export function isImmutableLocalImageCacheKey(key: string): boolean {
  return isCommittedAgentSessionAttachmentPath(key.slice(key.lastIndexOf('\0') + 1))
}
