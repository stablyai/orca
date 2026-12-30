import { DaemonProtocolError, DaemonRequestTimeoutError } from './daemon-errors'
import { readSentErrorCode } from './sent-error-code'

// Released apps match these sentences, so a new daemon must keep sending them unchanged.
const ERROR_MESSAGES = {
  connect_timeout: 'Connection timed out',
  hello_timeout: 'Hello response timed out',
  closed_before_hello: 'Connection closed before hello response',
  control_socket_closed: 'Control socket closed during connection',
  /** The daemon runs but takes no new work, or answered neither a create nor its cancel. */
  daemon_unavailable: 'Daemon temporarily unavailable; reconnect',
  /** A newer daemon took over the endpoint; this one must not start terminals. */
  endpoint_lost: 'Daemon no longer owns its endpoint; reconnect'
} as const

export type DaemonConnectionErrorCode = keyof typeof ERROR_MESSAGES

/** Why the app has no usable daemon, thrown by either side; an established connection that drops is `DaemonConnectionLostError`. */
export class DaemonConnectionError extends DaemonProtocolError {
  constructor(
    readonly connectionErrorCode: DaemonConnectionErrorCode,
    message: string = ERROR_MESSAGES[connectionErrorCode]
  ) {
    super(message)
  }
}

/** Only the app's own timer throws this: a daemon that answers, even with this sentence, is not hung and must not be stopped by pid. */
export class DaemonHelloTimeoutError extends DaemonConnectionError {
  constructor() {
    super('hello_timeout')
  }
}

/** Only the app's own timer throws this: nothing accepted the connection, as when a hung daemon has used up its Windows pipe instances. */
export class DaemonConnectTimeoutError extends DaemonConnectionError {
  constructor() {
    super('connect_timeout')
  }
}

/** A create and its cancel both went unanswered, so the daemon is stuck rather than slow. */
export class DaemonUnresponsiveError extends DaemonRequestTimeoutError {
  readonly connectionErrorCode = 'daemon_unavailable'

  constructor(override readonly cause: DaemonRequestTimeoutError) {
    super(ERROR_MESSAGES.daemon_unavailable)
  }
}

export function readDaemonConnectionErrorCode(
  error: unknown
): DaemonConnectionErrorCode | undefined {
  return error instanceof DaemonConnectionError || error instanceof DaemonUnresponsiveError
    ? error.connectionErrorCode
    : undefined
}

/** The connection error in a daemon's error reply, or null when it failed for any other reason. */
export function decodeDaemonConnectionError(
  message: string,
  sentCode: unknown
): DaemonConnectionError | null {
  const code = readSentErrorCode(ERROR_MESSAGES, message, sentCode)
  return code ? new DaemonConnectionError(code, message) : null
}
