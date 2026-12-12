import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { agentMessageShownName } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { MobileAgentMessageContext } from './mobile-agent-message-context'

/** Live names for several senders at once, in order; the same array until a name changes. */
export function useMobileAgentMessageNames(
  senders: readonly AgentMessageSender[]
): readonly (string | null)[] {
  const source = useContext(MobileAgentMessageContext)
  const subscribe = useCallback(
    (notify: () => void) => {
      const stops = source
        ? senders.map((sender) => source.subscribeFor(sender, undefined, notify))
        : []
      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    },
    [source, senders]
  )
  const read = useMemo(() => {
    let previous: readonly (string | null)[] = []
    return () => {
      const next = senders.map((sender) =>
        source ? source.name(sender) : agentMessageShownName(sender)
      )
      if (next.length !== previous.length || next.some((name, index) => name !== previous[index])) {
        previous = next
      }
      return previous
    }
  }, [source, senders])
  return useSyncExternalStore(subscribe, read, read)
}
