/** A synchronous `stillCurrent`'s answer now; null when it can only answer asynchronously. */
export function stillCurrentNow(stillCurrent: () => boolean | Promise<boolean>): boolean | null {
  try {
    const current = stillCurrent()
    return typeof current === 'boolean' ? current : null
  } catch {
    return false
  }
}

/** `stillCurrent`'s answer, sync or not; a throw is a no. */
export function stillCurrentLater(
  stillCurrent: () => boolean | Promise<boolean>
): Promise<boolean> {
  return Promise.resolve()
    .then(stillCurrent)
    .catch(() => false)
}
