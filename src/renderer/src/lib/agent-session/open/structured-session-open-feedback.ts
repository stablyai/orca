import type { ChatOpenUnavailable } from './chat-open-failure-toast'

/** `terminalGone` replaces the shared pane-unavailable notice for callers that name the agent themselves;
 *  `notLocated` the one for an agent its host answered it cannot find. `ended` replaces every "nothing
 *  to open" answer (not found, chat removed, terminal exited) for an agent the caller knows has ended,
 *  so it can say how the agent ended instead. */
export type StructuredSessionOpenFeedback = {
  unavailable: (agent?: string, context?: ChatOpenUnavailable) => void
  gone: (agent?: string) => void
  hostCannotOpen: (agent?: string) => void
  terminalGone?: () => void
  notLocated?: (agent?: string) => void
  ended?: (agent?: string) => void
}
