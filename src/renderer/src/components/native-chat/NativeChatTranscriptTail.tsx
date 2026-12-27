// What follows a transcript's rows: the running turn's line, then messages waiting behind it.
import type { ComponentProps } from 'react'
import type { NativeChatMessageListProps } from './native-chat-message-list-props'
import type { useNativeChatTranscriptSlots } from './conversation/slots/use-native-chat-transcript-slots'
import type { useNativeChatTranscriptTail } from './conversation/slots/native-chat-transcript-tail-row'
import { NativeChatBotFaceLine } from './bot-items/NativeChatBotFace'
import { NativeChatSwitchingAccountsLine } from './messages/reasoning/NativeChatSwitchingAccountsLine'
import { NativeChatTurnActivityLine } from './messages/reasoning/NativeChatTurnActivityLine'
import type { NativeChatTranscriptRowContext } from './messages/rows/NativeChatTranscriptRow'
import { NativeChatAwaitingInputRow } from './prompts/NativeChatAwaitingInputRow'
import { NativeChatWaitingTranscriptItems } from './viewport/virtualization/NativeChatTranscriptItems'

type TailLineProps = Pick<ReturnType<typeof useNativeChatTranscriptSlots>, 'liveLine'> &
  Pick<ReturnType<typeof useNativeChatTranscriptTail>, 'tailRow'> & {
    context: NativeChatTranscriptRowContext
    /** Null in a subagent's view, which switches no accounts. */
    agent: NativeChatMessageListProps['session']['agent'] | null
  }

function TailLine({ liveLine, tailRow, context, agent }: TailLineProps): React.JSX.Element | null {
  if (liveLine) {
    return <NativeChatTurnActivityLine line={liveLine} context={context} />
  }
  if (tailRow === 'awaiting-input') {
    return <NativeChatAwaitingInputRow subject={null} pending />
  }
  return agent ? <NativeChatSwitchingAccountsLine agent={agent} /> : null
}

export function NativeChatTranscriptTail({
  waitingSlots,
  ...line
}: TailLineProps & {
  waitingSlots: ComponentProps<typeof NativeChatWaitingTranscriptItems>['slots']
}): React.JSX.Element {
  return (
    <>
      {line.context.namesSpeakers ? (
        // The turn's bar already has the face; the line only keeps to the bot's lane.
        <NativeChatBotFaceLine bot={null}>
          <TailLine {...line} />
        </NativeChatBotFaceLine>
      ) : (
        <TailLine {...line} />
      )}
      <NativeChatWaitingTranscriptItems slots={waitingSlots} context={line.context} />
    </>
  )
}
