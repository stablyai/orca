import {
  registerReattachableProviderRelayAgent,
  type ProviderRelayWorkMarkers
} from '../../../provider-relay/app-provider-relays'
import {
  PI_RPC_BACKGROUND_COMMANDS_CHANNEL,
  PI_RPC_SUBAGENTS_CHANNEL
} from '../rpc-child-work-roster'
import { piRelayAckFloor } from './pi-relay-ack-floor'

/** Recorded with each Pi relay; PR 3 calls `registerPiRelayAgent` when Pi routing is enabled. */
export const PI_RELAY_AGENT = 'pi'

export function registerPiRelayAgent(): void {
  registerReattachableProviderRelayAgent(PI_RELAY_AGENT, {
    provider: 'pi',
    opensEnded: true
  })
}

const ID_KEY = [[['id']]]

/**
 * What the daemon's detached idle stop counts for Pi: the active turn (`agent_start`..`agent_end`)
 * and the subagent and background-command rosters carried on `setStatus` lines. A command-only
 * prompt emits no `agent_start`, so it opens no turn.
 */
export const PI_RELAY_WORK_MARKERS: ProviderRelayWorkMarkers = {
  agent: PI_RELAY_AGENT,
  ackFloor: piRelayAckFloor,
  markers: [
    { group: 'turn', name: 'agent_start', effect: 'start', key: [] },
    { group: 'turn', name: 'agent_end', effect: 'end', key: [] },
    {
      group: 'subagent',
      name: 'setStatus',
      effect: 'roster',
      when: [{ path: ['statusKey'], is: PI_RPC_SUBAGENTS_CHANNEL.statusKey }],
      list: ['statusText', PI_RPC_SUBAGENTS_CHANNEL.field],
      key: ID_KEY
    },
    {
      group: 'command',
      name: 'setStatus',
      effect: 'roster',
      when: [{ path: ['statusKey'], is: PI_RPC_BACKGROUND_COMMANDS_CHANNEL.statusKey }],
      list: ['statusText', PI_RPC_BACKGROUND_COMMANDS_CHANNEL.field],
      key: ID_KEY
    }
  ]
}

/** Open Pi work at detach, keyed as `PI_RELAY_WORK_MARKERS` key it (`subagents` and `commands` use wire ids). */
export function piRelayOpenWork(open: {
  turnRunning: boolean
  subagents: readonly string[]
  commands: readonly string[]
}): Record<string, string[][]> {
  return {
    turn: open.turnRunning ? [['']] : [],
    subagent: open.subagents.map((id) => [id]),
    command: open.commands.map((id) => [id])
  }
}
