import type { AgentSessionDispatchOutcome } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { JsonlRpcRequestOptions } from '../../jsonl-rpc/peer-oversized-record'
import type { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { PiRpcState } from './rpc-protocol'

/** What a Pi child's turns need from its session. */
export type PiRpcTurnDeps = {
  lane: JsonlRpcTimelineLane
  generation: string
  /** Message rows' scope instead: the run that started a kept agent, so its replay rewrites them. */
  messageScope?: string
  /** The agent's output may replay from inside a message (a kept agent's reattach). */
  replays?: boolean
  /** This app's id scope for a kept agent, which may replay another app's acknowledgements. */
  replyScope?: string
  /** A kept agent's: the line being read is from its replay, so an earlier app's. */
  replayed?: () => boolean
  send: (frame: JsonlRpcRecord) => Promise<void>
  request: (
    command: string,
    params?: Record<string, unknown>,
    options?: JsonlRpcRequestOptions
  ) => Promise<unknown>
  settled: (id: string, outcome: AgentSessionDispatchOutcome) => void
  /** Pi took this send, before it opens a turn for it; while one runs, it steers it into that turn.
   *  `opener`: the send that starts a run from idle, which joined no turn. */
  accepting?: (id: string, opener: boolean) => void
  idle: () => void
  /** Called after the timeline accepts the turn end. */
  turnEnded?: () => void
  failed: (error: Error) => void
  diagnostic?: (error: unknown) => void
  prepareStateObservation?: () => (state: PiRpcState) => void
}
