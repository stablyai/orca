export async function waitForProcessExitBeforeDeadline(
  exitPromise: Promise<void>,
  timeoutMs: number
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  try {
    return await Promise.race([exitPromise.then(() => true), timeout])
  } finally {
    // A live grace timer delays the parent spawnSync even after this short-lived entry exits.
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export async function waitForProcessExitUntil(
  exitPromise: Promise<void>,
  timeoutMs: number
): Promise<void> {
  await waitForProcessExitBeforeDeadline(exitPromise, timeoutMs)
}

/** A close can return once the kill is sent; callers that need the exit itself (removing what the
 *  process may still write on its way out) wait for it here, at once when it was already seen. */
export function waitForProviderExitUntil(
  child: { onExit(listener: () => void): void },
  timeoutMs: number
): Promise<void> {
  return waitForProcessExitUntil(new Promise<void>((resolve) => child.onExit(resolve)), timeoutMs)
}

/** Like `waitForProviderExitUntil`, but reports whether exit was confirmed before `timeoutMs`. */
export function waitForProviderExitBeforeDeadline(
  child: { onExit(listener: () => void): void },
  timeoutMs: number
): Promise<boolean> {
  return waitForProcessExitBeforeDeadline(
    new Promise<void>((resolve) => child.onExit(resolve)),
    timeoutMs
  )
}
