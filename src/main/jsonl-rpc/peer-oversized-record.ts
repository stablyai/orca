import type { NdjsonRejectedRecord } from '../../shared/json-stream/main-process-ndjson-framer'

/** A reply over the line cap, refused for the one request that asked to survive it. */
class JsonlRpcReplyTooLargeError extends Error {
  constructor(
    readonly command: string,
    readonly observedBytes: number,
    readonly maxBytes: number
  ) {
    super(`Agent reply to ${command} exceeded ${maxBytes} bytes`)
    this.name = 'JsonlRpcReplyTooLargeError'
  }
}

export type JsonlRpcRequestOptions = {
  timeoutMs?: number | null
  /** An optional read whose oversized reply fails only itself instead of the stream. */
  oversizedReply?: 'reject'
}

// Pi echoes opaque ids before the response payload; the category survives its waiter's timeout.
const OVERSIZED_REPLY_HEAD =
  /^\{"id":"(orca-optional-(?:([0-9a-f]+)-)?([1-9]\d*))","type":"response"(?=[,}])/

/**
 * Only an issued optional reply can be dropped alone. Complete-queue loss may also omit
 * lifecycle records, even when its prefix identifies an optional reply.
 */
function oversizedReplyRequest(
  rejected: Extract<NdjsonRejectedRecord, { kind: 'line-too-long' }>,
  idScope: string,
  highestOptionalAssigned: number
): { id: string | null; foreign: boolean } | null {
  const head = OVERSIZED_REPLY_HEAD.exec(rejected.prefix)
  if (!head || rejected.droppedCompleteRecords) {
    return null
  }
  // An earlier app's optional read (its scope, or none before scopes), answered after its agent was
  // kept: no request of this peer's.
  if (head[2] !== idScope) {
    return { id: null, foreign: true }
  }
  const number = Number(head[3])
  const issued = Number.isSafeInteger(number) && number <= highestOptionalAssigned
  return issued ? { id: head[1], foreign: false } : null
}

// Pi leads every event with its type; replies and dialog requests have waiters and cannot be skipped.
const OVERSIZED_EVENT_HEAD = /^\{"type":"([a-z_]+)"(?=[,}])/

/** An event over the line cap is dropped alone; its type lets the dialect keep the turn going. */
function oversizedEventType(
  rejected: Extract<NdjsonRejectedRecord, { kind: 'line-too-long' }>
): string | null {
  const type = OVERSIZED_EVENT_HEAD.exec(rejected.prefix)?.[1]
  return !type ||
    rejected.droppedCompleteRecords ||
    type === 'response' ||
    type === 'extension_ui_request'
    ? null
    : type
}

type JsonlRpcOversizedRecordTarget = {
  /** This peer's id scope; an earlier app's oversized reply is no request of this one's. */
  idScope: string
  highestOptionalAssigned: number
  maxLineBytes: number
  pendingCommand: (id: string) => string | undefined
  rejectPending: (id: string, error: Error) => void
  skipEvent: (type: string) => void
  close: (error: Error) => void
}

/** An event or an optional reply fails alone; anything else may be awaited, so the stream ends. */
export function settleOversizedJsonlRecord(
  rejected: Extract<NdjsonRejectedRecord, { kind: 'line-too-long' }>,
  target: JsonlRpcOversizedRecordTarget
): void {
  const reply = oversizedReplyRequest(rejected, target.idScope, target.highestOptionalAssigned)
  if (reply?.foreign) {
    return
  }
  const id = reply?.id
  if (id) {
    const command = target.pendingCommand(id)
    if (command) {
      const error = new JsonlRpcReplyTooLargeError(
        command,
        rejected.observedBytes,
        target.maxLineBytes
      )
      target.rejectPending(id, error)
    }
    return
  }
  const event = oversizedEventType(rejected)
  if (event) {
    target.skipEvent(event)
  } else {
    target.close(new Error('JSON-lines RPC record exceeded the size limit'))
  }
}
