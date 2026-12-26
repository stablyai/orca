import type { ReactNode } from 'react'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { NativeChatTimedRow } from '../conversation/slots/native-chat-timed-rows'
import {
  NativeChatWorkerApprovalTimeline,
  nativeChatWorkerApprovalParty
} from '../worker-approvals/NativeChatWorkerApprovals'
import { useNativeChatModPanesContext } from './native-chat-mod-panes-context'
import { useNativeChatModPlacedRows } from './use-native-chat-mod-placed-rows'

type Pane = Parameters<typeof nativeChatWorkerApprovalParty>[0] &
  Pick<NativeChatStructuredViewProps, 'target'>

/** The chat's timed rows: its workers' approvals, and the rows mods placed in the conversation. */
export function NativeChatModTimeline({
  pane,
  session,
  controller,
  children
}: {
  pane: Pane
  session: { messages: readonly NativeChatMessage[] }
  controller: { status: string; hasOlder: boolean }
  children: (rows: readonly NativeChatTimedRow[]) => ReactNode
}): React.JSX.Element {
  const placed = useNativeChatModPanesContext()?.placed
  const withPlacedRows = useNativeChatModPlacedRows(placed, session.messages, controller)
  return (
    <NativeChatWorkerApprovalTimeline
      party={nativeChatWorkerApprovalParty(pane)}
      target={pane.target}
    >
      {(rows) => children(withPlacedRows(rows))}
    </NativeChatWorkerApprovalTimeline>
  )
}
