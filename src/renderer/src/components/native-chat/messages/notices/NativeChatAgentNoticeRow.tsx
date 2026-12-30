import { AlertCircle, Info } from 'lucide-react'
import type { AgentNotice } from '#shared/native-chat/transcript/notices/agent-notice'
import { NativeChatEventRow } from '../events/NativeChatEventRow'

/** An agent's own notice: one quiet line, its longer text on click. */
export function NativeChatAgentNoticeRow({
  notice,
  messageId,
  timestamp
}: {
  notice: AgentNotice
  messageId?: string
  timestamp?: number | null
}): React.JSX.Element {
  const Icon = notice.problem ? AlertCircle : Info
  return (
    <NativeChatEventRow
      icon={<Icon aria-hidden className="size-3.5" />}
      label={notice.title}
      timestamp={timestamp}
      details={
        notice.description ? <p className="whitespace-pre-wrap">{notice.description}</p> : undefined
      }
      disclosureKey={messageId && `agent-notice:${messageId}`}
    >
      {notice.title}
    </NativeChatEventRow>
  )
}
