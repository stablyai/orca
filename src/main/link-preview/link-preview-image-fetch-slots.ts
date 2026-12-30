// A document with many images queues its fetches instead of opening a socket for each at once.
const MAX_IMAGE_FETCHES = 6
let imageFetches = 0
/** Waiters in arrival order; waking one hands it a slot already counted in `imageFetches`. */
const waitingImageFetches = new Set<() => void>()

function releaseImageFetchSlot(): void {
  const next = waitingImageFetches.values().next().value
  if (next) {
    // The slot passes straight to the next waiter, so a newcomer can't take it in between.
    next()
  } else {
    imageFetches -= 1
  }
}

/** Runs `fetch` in one of six slots; null when `signal` aborts before a slot frees up. */
export async function withImageFetchSlot(
  signal: AbortSignal,
  fetch: () => Promise<string | null>
): Promise<string | null> {
  if (signal.aborted) {
    return null
  }
  if (imageFetches < MAX_IMAGE_FETCHES) {
    imageFetches += 1
  } else {
    const granted = await new Promise<boolean>((resolve) => {
      const wake = (): void => {
        waitingImageFetches.delete(wake)
        signal.removeEventListener('abort', abort)
        resolve(true)
      }
      const abort = (): void => {
        waitingImageFetches.delete(wake)
        resolve(false)
      }
      waitingImageFetches.add(wake)
      signal.addEventListener('abort', abort, { once: true })
    })
    if (!granted) {
      return null
    }
  }
  try {
    return await fetch()
  } finally {
    releaseImageFetchSlot()
  }
}
