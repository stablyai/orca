/** An upload being received: where its bytes go, how many came, and what teardown may undo. */
export type InFlightUpload = {
  callerKey: string
  uploadDir: string
  name: string
  /** Null for an item's staged upload, which no chat holds yet. */
  sessionId: string | null
  expectedLength: number
  receivedLength: number
  /** Set once this upload created its folder or part file, so teardown undoes only those. */
  owned: boolean
  part: boolean
  /** Pipelined appendChunk calls awaiting their turn on this upload's ordered write chain. */
  pendingAppends: number
  appendTail: Promise<void>
}
