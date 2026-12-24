/** An agent that can take a waiting message now, without ending its turn, declares this. */
export type StructuredAgentSessionAdapterSendNow = {
  deliverNow?: {
    /** Sends the live child holds for its running step, by client message id. */
    waiting(sessionId: string): ReadonlySet<string> | undefined
    /** Delivers one of `waiting` once, keeping the turn and its work; false: nothing was done. */
    send(input: { sessionId: string; clientMessageId: string; fence: number }): Promise<boolean>
  }
}
