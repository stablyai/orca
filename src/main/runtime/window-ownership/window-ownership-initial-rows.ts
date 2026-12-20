import type { WindowOwnershipPorts } from './window-ownership-ports'

/** Bound project pop-out's initial-row wait (P9) and never reject a claim on scan errors; the membership watch reconciles when rows land. */
export async function waitForInitialRowsBounded(
  ports: WindowOwnershipPorts,
  timeoutMs: number
): Promise<void> {
  const wait = ports.catalog.waitForInitialRows?.()
  if (!wait) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    wait.catch((error: unknown) =>
      console.warn('[window-ownership] initial row wait failed; claiming with cached rows:', error)
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    })
  ]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  })
}
