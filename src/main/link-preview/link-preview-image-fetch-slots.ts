// A document with many images queues its fetches instead of opening a socket for each at once.
const MAX_IMAGE_FETCHES = 6
let imageFetches = 0
const waitingImageFetches = new Set<() => void>()

function admitNextImageFetch(): void {
  if (imageFetches < MAX_IMAGE_FETCHES) {
    waitingImageFetches.values().next().value?.()
  }
}

export async function withImageFetchSlot(
  signal: AbortSignal,
  fetch: () => Promise<string | null>
): Promise<string | null> {
  if (imageFetches >= MAX_IMAGE_FETCHES) {
    await new Promise<void>((resolve) => {
      const wake = (): void => {
        waitingImageFetches.delete(wake)
        signal.removeEventListener('abort', wake)
        resolve()
      }
      waitingImageFetches.add(wake)
      signal.addEventListener('abort', wake)
    })
  }
  if (signal.aborted) {
    admitNextImageFetch()
    return null
  }
  imageFetches += 1
  try {
    return await fetch()
  } finally {
    imageFetches -= 1
    admitNextImageFetch()
  }
}
