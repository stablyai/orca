import type { RemoteFetchResult } from '../../../runtime/repositories/runtime-remote-fetch-controller'

// Most base fetches finish within a couple of seconds; offering the choice sooner would only flash.
const OFFER_EXISTING_BASE_AFTER_MS = 5_000

const choosers = new Map<string, () => void>()

/** The user chose to stop waiting and create from the tracking ref already on disk. */
export function chooseExistingBase(creationId: string): void {
  choosers.get(creationId)?.()
}

/**
 * Wait for the base refresh, but once the wait is noticeable let the user start from the
 * existing tracking ref instead. The refresh itself keeps running for later creates.
 */
export async function awaitBaseRefreshOrExistingBase(args: {
  refresh: Promise<RemoteFetchResult>
  creationId: string | undefined
  /** The tracking ref a new branch can start from now; absent when there is none to use. */
  existingBase: string | undefined
  offer: (existingBase: string) => void
}): Promise<RemoteFetchResult | 'existing-base'> {
  const { creationId, existingBase } = args
  if (!creationId || !existingBase) {
    return args.refresh
  }
  let choose = (): void => {}
  const chosen = new Promise<'existing-base'>((resolve) => {
    choose = () => resolve('existing-base')
  })
  choosers.set(creationId, choose)
  const offerTimer = setTimeout(() => args.offer(existingBase), OFFER_EXISTING_BASE_AFTER_MS)
  try {
    return await Promise.race([args.refresh, chosen])
  } finally {
    clearTimeout(offerTimer)
    if (choosers.get(creationId) === choose) {
      choosers.delete(creationId)
    }
  }
}
