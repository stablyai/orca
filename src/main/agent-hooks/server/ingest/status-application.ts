import type { AgentStatusObservationOrigin } from '#shared/agent-status/contracts/agent-status-observation'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { IncomingAgentHookEvent } from './incoming-hook-event'

export type StatusApplication = {
  /** Runs once the pane's status takes the event. */
  onAccepted?: () => void
  origin?: AgentStatusObservationOrigin
  observedAt?: number
  /** Spooled before this server started: unfinished work it writes stays unconfirmed, like hydrated rows. */
  restored?: true
  /** The row this change replaces for subscribers, when it isn't the pane's current one. */
  mutationBefore?: EnrichedAgentHookEventPayload
  newRun?: boolean
  retireBinding?: boolean
  /** The pane's row is an ended agent's: it is `mutationBefore`, and the new row is not built on it. */
  replacesEndedAgent?: boolean
  /** Lets a Claude Stop wait for its Stop hooks; applies it once they returned. */
  landHeldStop?: (event: IncomingAgentHookEvent) => void
}
