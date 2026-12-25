/** Pure gate facts for session-turn nudges; busy input steers or queues while the orchestration DB retains mail ownership. */

/** Read both facts from the full reduced timeline so downstream callers cannot infer idle from a page. */
export type StructuredSessionGateFacts = {
  turnRunning: boolean
  /** A pending approval or question only a human can clear. */
  awaitingHuman: boolean
}
