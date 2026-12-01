import { PI_RPC_PEER_OPTIONS } from '../prompts/rpc-prompt'
import type {
  ProviderRelayKeepSpec,
  ProviderRelayWorkMarker
} from '../../../daemon/protocol/daemon-provider-relay-protocol'
import {
  registerReattachableProviderRelayAgent,
  type ProviderRelayWorkMarkers
} from '../../../provider-relay/app-provider-relays'
import { PiRelayAckFloor } from './pi-relay-ack-floor'
import type { PiRpcSession } from '../rpc-session'
import { PI_BACKGROUND_WORK_STATUS_KEY } from '../background-work/rpc-background-work-bridge-source'
import { PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY } from '../../managed-extensions/agent-status/agent-status-subagent-roster-source'

/** Recorded with each Pi relay; this build reattaches it. */
export const PI_RELAY_AGENT = 'pi-rpc'
registerReattachableProviderRelayAgent(PI_RELAY_AGENT, { provider: 'pi' })

const marker = (group: string, name: string, effect: 'start' | 'end'): ProviderRelayWorkMarker => ({
  group,
  name,
  effect,
  key: []
})

/**
 * What the open app's idle stop counts for Pi, as the daemon reads Pi's lines: a run from its
 * start until it ends or settles, and a compaction. Dialogs count as the daemon's held requests.
 */
export const PI_RELAY_WORK_MARKERS: ProviderRelayWorkMarkers = {
  agent: PI_RELAY_AGENT,
  ackFloor: () => new PiRelayAckFloor(),
  markers: [
    marker('turn', 'agent_start', 'start'),
    marker('turn', 'agent_end', 'end'),
    marker('turn', 'agent_settled', 'end'),
    ...['compaction', 'auto_compaction'].flatMap((name) => [
      marker('compaction', `${name}_start`, 'start'),
      marker('compaction', `${name}_end`, 'end')
    ])
  ]
}

/** Pi asks the person through its extension UI requests; only these wait for an answer. */
const PI_DIALOG_METHODS = ['confirm', 'select', 'input', 'editor']

/**
 * Status lines Orca's own Pi extensions send once or on change (the background-work bridge's
 * instance, the subagent roster); the latest of each is kept, so a reattach knows them too.
 */
export const PI_RELAY_KEPT_STATUS = [
  PI_BACKGROUND_WORK_STATUS_KEY,
  PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY
].map((key) => `"statusKey":${JSON.stringify(key)}`)

const PI_RELAY_STATUS_WITHIN = 1024
/** The latest assistant message's start names it: a replay its cap cut inside it finds its rows. */
export const PI_RELAY_KEPT_MESSAGE_START = '{"type":"message_start","message":{"role":"assistant"'

/** Pi keeps its own session state, so a reattach reads it again (`get_state`) and keeps only the
 *  dialogs it still waits on, its extensions' latest status, and the launch's note. */
export function piRelayKeep(note: string): ProviderRelayKeepSpec {
  return {
    answers: [],
    lines: [...PI_RELAY_KEPT_STATUS, PI_RELAY_KEPT_MESSAGE_START],
    // Pi's status frame names its key right after its type, id and method.
    linesWithin: PI_RELAY_STATUS_WITHIN,
    // Longer lines Pi's reader drops anyway, so the daemon never rebuilds or spools them.
    maxLineBytes: PI_RPC_PEER_OPTIONS.maxLineBytes,
    outstanding: [],
    dialogs: {
      request: 'extension_ui_request',
      answer: 'extension_ui_response',
      methods: PI_DIALOG_METHODS
    },
    note
  }
}

/**
 * What a relayed chat's agent holds open at a quit's hand-off, keyed as the markers key them. No
 * Pi line ends a subagent or bridge-reported background work, so with either the work is unknown
 * (null): the daemon keeps the agent until its detached cap rather than track work it can't see end.
 */
/** The adapter's `relayOpenWork`, for its chats' sessions. */
export function piRelayOpenWork(
  sessions: ReadonlyMap<string, Pick<PiRpcSession, 'relayed' | 'turns' | 'dialogs'>>
): (id: string, turn: boolean) => Record<string, string[][]> | null {
  return (id, turn) => piSessionRelayOpenWork(sessions.get(id), turn)
}

export function piSessionRelayOpenWork(
  session: Pick<PiRpcSession, 'relayed' | 'turns' | 'dialogs'> | undefined,
  turn: boolean
): Record<string, string[][]> | null {
  if (
    !session?.relayed ||
    session.dialogs.liveSubagents().length > 0 ||
    session.dialogs.backgroundWork.heldWork
  ) {
    return null
  }
  return {
    turn: turn ? [['']] : [],
    compaction: session.turns.compaction.running ? [['']] : []
  }
}
