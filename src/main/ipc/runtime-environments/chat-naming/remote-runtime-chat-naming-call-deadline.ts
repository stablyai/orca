/** Bounds one chat naming call end to end, admission and preparation included. */

/**
 * The abort signal lets queued admission and the send cancel at the deadline; the race also
 * frees the caller when a preparation helper ignores the signal, so later pushes and resyncs
 * for the host are never held behind it.
 */
export async function withChatNamingCallDeadline<T>(
  call: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      call(signal),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(signal.reason), timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}
