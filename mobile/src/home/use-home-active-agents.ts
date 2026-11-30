import { useMemo } from 'react'
import {
  selectActiveAgents,
  storedActiveCount,
  type AgentListInput
} from '../agents/agent-list-rows'
import { resolveHomeHostConnectionState } from '../transport/hosts/home-host-auto-connect'

// Counts read before this moment come from an earlier launch's store; only those keep Active's room.
const HOME_LAUNCHED_AT = Date.now()

/**
 * Feed's Active rows, and the room Active keeps on a cold launch for the rows a computer on its first
 * connect will likely bring. A computer that drops to reconnecting gives that room back; one Home gave
 * up on keeps neither.
 */
export function useHomeActiveAgents(
  agentList: AgentListInput,
  autoConnectHostIds: readonly string[],
  unreachableHosts: ReadonlySet<string>
): { activeAgents: ReturnType<typeof selectActiveAgents>; activeRowsExpected: number } {
  const { hostStates } = agentList
  const activeAgents = useMemo(
    () => selectActiveAgents(agentList, (hostId) => !unreachableHosts.has(hostId)),
    [agentList, unreachableHosts]
  )
  const activeRowsExpected = useMemo(
    () =>
      storedActiveCount(
        agentList,
        (hostId) => {
          const state = resolveHomeHostConnectionState(
            hostId,
            hostStates[hostId],
            autoConnectHostIds
          )
          return (
            !unreachableHosts.has(hostId) &&
            (state === 'connecting' || state === 'handshaking' || state === 'connected')
          )
        },
        HOME_LAUNCHED_AT
      ),
    [agentList, autoConnectHostIds, hostStates, unreachableHosts]
  )
  return { activeAgents, activeRowsExpected }
}
