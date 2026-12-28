export const INITIAL_RETRY_ATTEMPTS = 5
export const INITIAL_RETRY_DELAY_MS = 2000
export const RECONNECT_BACKOFF_MS = [1000, 2000, 5000, 5000, 10000, 10000, 10000, 30000, 30000]
export const CONNECT_TIMEOUT_MS = 30_000
export const SSH_CREDENTIAL_TIMEOUT_MS = 120_000

/** Pause an operation's deadline only for its own credential UI. A later
 * command sharing a route must not inherit the earlier command's wait. */
export function startSshOperationTimeout(
  expire: () => void,
  timeoutMs: number,
  elapsedMs?: () => number
): () => void {
  if (!elapsedMs) {
    const timer = setTimeout(expire, timeoutMs)
    return () => clearTimeout(timer)
  }
  const initial = elapsedMs()
  const deadline = performance.now() + timeoutMs
  const check = (): void => {
    const credit = Math.min(SSH_CREDENTIAL_TIMEOUT_MS, elapsedMs() - initial)
    const remaining = deadline + credit - performance.now()
    if (remaining > 1) {
      timer = setTimeout(check, remaining)
    } else {
      expire()
    }
  }
  let timer = setTimeout(check, timeoutMs)
  return () => clearTimeout(timer)
}
