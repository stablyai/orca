import { useMemo } from 'react'
import {
  useStreamedTranscript,
  type StreamedReply
} from '../session/structured/read/streamed-reply-hold'
import { NativeChatSubagentTranscripts } from './NativeChatSubagentTranscripts'

type TranscriptsProps = React.ComponentProps<typeof NativeChatSubagentTranscripts>

/** The transcript of a pane that sits out a streaming reply: only this redraws as the text grows. */
export function NativeChatStreamedTranscripts({
  reply,
  session,
  journalItems,
  ...props
}: TranscriptsProps & {
  reply: StreamedReply | null
  journalItems: NonNullable<TranscriptsProps['journalItems']>
}): React.JSX.Element {
  const settled = useMemo(
    () => ({ journalItems, messages: session.messages }),
    [journalItems, session.messages]
  )
  const shown = useStreamedTranscript(reply, settled)
  const shownSession = useMemo(
    () =>
      shown.messages === session.messages ? session : { ...session, messages: shown.messages },
    [session, shown.messages]
  )
  return (
    <NativeChatSubagentTranscripts
      {...props}
      session={shownSession}
      journalItems={shown.journalItems}
    />
  )
}
