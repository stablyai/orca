// The reply outbox as the local Weixin host reads it: read fresh, since a drain can run before the
// chat host that owns the journal is in.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export function weixinReplyJournal(
  override?: () => ConnectorReplyJournal | null
): ConnectorReplyJournal | null {
  return override?.() ?? getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null
}
