import { createContext } from 'react'
import { useStructuredSessionChildRowContext } from '../../tools/tasks/use-structured-session-child-row-context'

/** This client's clock minus the chat host's: 0 where the times are already in this
 *  client's time, as a workflow run's agents are. */
export const NativeChatHostClockOffsetContext = createContext(0)

/** Its own component, so a moved offset redraws only the running clocks that read it. */
export function NativeChatHostClockProvider({
  paneKey,
  children
}: {
  paneKey: string
  children: React.ReactNode
}): React.JSX.Element {
  const offset = useStructuredSessionChildRowContext(paneKey)?.hostClockOffsetMs ?? 0
  return (
    <NativeChatHostClockOffsetContext value={offset}>{children}</NativeChatHostClockOffsetContext>
  )
}
