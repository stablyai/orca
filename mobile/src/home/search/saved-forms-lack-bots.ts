import { MOBILE_WEB_PAGE_VERSION_BOTS_IN_LAUNCHER } from '../../transport/web-bundle/mobile-web-bundle-compat'
import { deriveHostCacheKey } from '../../mobile-web-shell/generations/host-cache-key'
import { processGenerationStore } from '../../mobile-web-shell/generations/process-generation-store'

// A store busy saving a page answers late; the bots list opens rather than the tap waiting on it.
const READ_LIMIT_MS = 300

const offersBots = new Set<string>()

async function anyLacksBots(hostIds: readonly string[]): Promise<boolean> {
  const store = processGenerationStore()
  let lacks = false
  for (const hostId of hostIds) {
    const saved = await store.readActiveGeneration(deriveHostCacheKey(hostId))
    if (saved === null) {
      continue
    }
    if ((saved.manifest.pageVersion ?? 0) < MOBILE_WEB_PAGE_VERSION_BOTS_IN_LAUNCHER) {
      lacks = true
    } else {
      offersBots.add(hostId)
    }
  }
  return lacks
}

/**
 * Whether some computer's saved page, which opens before an updated desktop's, predates bots in its form.
 * `hostIds` run latest first; all are read the other way, since each read marks its page as the latest used.
 */
export async function savedFormsLackBots(hostIds: readonly string[]): Promise<boolean> {
  if (hostIds.every((hostId) => offersBots.has(hostId))) {
    return false
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), READ_LIMIT_MS)
  })
  try {
    return await Promise.race([anyLacksBots(hostIds.toReversed()), late])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}
