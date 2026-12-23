import { Fragment, type ReactElement } from 'react'
import { View } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { tuiAgentDisplayName } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { MobileNativeChatLiveLine as LiveLine } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import { MobileNativeChatAwaitingInputRow } from '../messages/MobileNativeChatAwaitingInputRow'
import { MobileNativeChatLiveLine } from '../messages/MobileNativeChatLiveLine'

type MobileNativeChatListRow = { item: NativeChatMessage; index: number }

export function mobileNativeChatListFooter(args: {
  awaitingInput: 'shown' | 'unshown' | null
  liveLine: LiveLine | null
  /** The gap under the last row the list draws. */
  gapAbove: number
  agent: string | null | undefined
  onToggleReasoning: (key: string) => void
  fontScale: number
  waitingRows: readonly MobileNativeChatListRow[]
  renderRow: (row: MobileNativeChatListRow) => ReactElement
}): ReactElement | null {
  const liveStatus =
    args.awaitingInput === 'unshown' ? (
      <View style={args.gapAbove > 0 ? { paddingTop: args.gapAbove } : undefined}>
        <MobileNativeChatAwaitingInputRow subject={null} pending fontScale={args.fontScale} />
      </View>
    ) : args.liveLine ? (
      <MobileNativeChatLiveLine
        line={args.liveLine}
        waitingOn={args.agent ? (tuiAgentDisplayName(args.agent) ?? args.agent) : null}
        onToggleReasoning={args.onToggleReasoning}
        fontScale={args.fontScale}
        gapAbove={args.gapAbove}
      />
    ) : null
  if (args.waitingRows.length === 0) {
    return liveStatus
  }
  return (
    <>
      {liveStatus}
      {args.waitingRows.map((row) => (
        <Fragment key={row.item.id}>{args.renderRow(row)}</Fragment>
      ))}
    </>
  )
}
