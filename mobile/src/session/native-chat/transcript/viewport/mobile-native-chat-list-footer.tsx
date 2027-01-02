import { Fragment, type ReactElement } from 'react'
import { View } from 'react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { useMobileTuiAgentLabels } from '../../../../agents/use-mobile-tui-agent-label'
import type { MobileNativeChatLiveLine as LiveLine } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import { MobileNativeChatAwaitingInputRow } from '../messages/MobileNativeChatAwaitingInputRow'
import { MobileNativeChatLiveLine } from '../messages/MobileNativeChatLiveLine'
import type { MobileNativeChatPromptCardState } from '../messages/mobile-native-chat-prompt-card-state'

type MobileNativeChatListRow = { item: NativeChatMessage; index: number }

export function mobileNativeChatListFooter(args: {
  /** Marks the end of the last row; in the footer, so a held list keeps the read it draws. */
  readMark: ReactElement | null
  awaitingInput: 'shown' | 'unshown' | null
  liveLine: LiveLine | null
  promptCardState: MobileNativeChatPromptCardState | null
  /** The gap under the last row the list draws. */
  gapAbove: number
  agent: string | null | undefined
  agentLabel?: (agent: string) => string
  onToggleReasoning: (key: string) => void
  fontScale: number
  waitingRows: readonly MobileNativeChatListRow[]
  renderRow: (row: MobileNativeChatListRow) => ReactElement
}): ReactElement | null {
  // A folded question's own row already says it waits.
  const { liveLine } = args
  const shownLine =
    liveLine?.waitingOnYou && args.promptCardState?.phase === 'folded' ? null : liveLine
  const liveStatus =
    args.awaitingInput === 'unshown' ? (
      <View style={args.gapAbove > 0 ? { paddingTop: args.gapAbove } : undefined}>
        <MobileNativeChatAwaitingInputRow subject={null} pending fontScale={args.fontScale} />
      </View>
    ) : shownLine ? (
      <MobileNativeChatLiveLine
        line={shownLine}
        waitingOn={args.agent ? (args.agentLabel ?? mobileTuiAgentLabel)(args.agent) : null}
        onToggleReasoning={args.onToggleReasoning}
        fontScale={args.fontScale}
        gapAbove={args.gapAbove}
      />
    ) : null
  if (!liveStatus && args.waitingRows.length === 0) {
    return args.readMark
  }
  return (
    <>
      {args.readMark}
      {liveStatus}
      {args.waitingRows.map((row) => (
        <Fragment key={row.item.id}>{args.renderRow(row)}</Fragment>
      ))}
    </>
  )
}

export function useMobileNativeChatListFooter(
  args: Omit<Parameters<typeof mobileNativeChatListFooter>[0], 'agentLabel'>
): ReactElement | null {
  const agentLabel = useMobileTuiAgentLabels()
  return mobileNativeChatListFooter({ ...args, agentLabel })
}
