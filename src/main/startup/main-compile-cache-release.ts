import module from 'node:module'
import { runAfterFirstWindowShown } from './main-window/first-window-deferral'

const FIRST_WINDOW_FALLBACK_MS = 30_000
const STARTUP_LOADS_SETTLED_MS = 30_000

/** Node keeps every compile cache file it has read in memory (about 24 MB) until the cache is saved. */
export function scheduleMainCompileCacheRelease(): void {
  if (!module.getCompileCacheDir()) {
    return
  }
  runAfterFirstWindowShown(() => {
    setTimeout(() => {
      try {
        module.flushCompileCache()
      } catch (error) {
        console.warn('[compile-cache] could not release the loaded cache:', error)
      }
    }, STARTUP_LOADS_SETTLED_MS).unref()
  }, FIRST_WINDOW_FALLBACK_MS)
}
