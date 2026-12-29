import { MOBILE_WEB_PAGE_VERSION_BOTS_IN_LAUNCHER } from '../../transport/web-bundle/mobile-web-bundle-compat'
import { deriveHostCacheKey } from '../../mobile-web-shell/generations/host-cache-key'
import { processGenerationStore } from '../../mobile-web-shell/generations/process-generation-store'

// A store busy saving a page answers late; the bots list opens rather than the tap waiting on it.
const READ_LIMIT_MS = 300

async function anyLacksBots(hostIds: readonly string[]): Promise<boolean> {
  const store = processGenerationStore()
  for (const hostId of hostIds) {
    const saved = await store.readActiveGeneration(deriveHostCacheKey(hostId), 'inspect')
    if (saved && (saved.manifest.pageVersion ?? 0) < MOBILE_WEB_PAGE_VERSION_BOTS_IN_LAUNCHER) {
      return true
    }
  }
  return false
}

// A rollback or a newly paired host can change the saved page between taps.
export async function savedFormsLackBots(hostIds: readonly string[]): Promise<boolean> {
  if (hostIds.length === 0) {
    return false
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), READ_LIMIT_MS)
  })
  try {
    return await Promise.race([anyLacksBots(hostIds), late])
  } catch {
    return true
  } finally {
    clearTimeout(timer)
  }
}
