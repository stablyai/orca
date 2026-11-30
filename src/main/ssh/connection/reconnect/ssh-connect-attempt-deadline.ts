import { CONNECT_ATTEMPT_DEADLINE_MS } from '../ssh-connection-timing'

const CONNECT_ATTEMPT_DEADLINE_NAME = 'SshConnectAttemptDeadlineError'

/** Each await in an attempt has its own bound; this caps the attempt as a whole so a missed one cannot strand the host in "connecting" (no redial, no ladder). Open credential prompts extend it. */
export function withConnectAttemptDeadline(
  attempt: Promise<void>,
  isWaitingOnUser: () => boolean,
  deadlineMs = CONNECT_ATTEMPT_DEADLINE_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>
    const arm = (): void => {
      timer = setTimeout(
        () => (isWaitingOnUser() ? arm() : reject(createConnectAttemptDeadlineError())),
        deadlineMs
      )
    }
    arm()
    attempt.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

// client-timeout level keeps it transient, so the initial retries and the reconnect ladder both redial.
function createConnectAttemptDeadlineError(): Error {
  const error = new Error('SSH connection attempt stalled; retrying')
  error.name = CONNECT_ATTEMPT_DEADLINE_NAME
  return Object.assign(error, { level: 'client-timeout' })
}

export function isConnectAttemptDeadlineError(err: Error): boolean {
  return err.name === CONNECT_ATTEMPT_DEADLINE_NAME
}
