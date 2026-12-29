import { useCallback, useEffect, useRef } from 'react'
import type { PluginMarketplaceHostListing } from '../../../../../preload/api/plugins/plugin-host-api'
import type { PluginPagePreview } from './use-plugin-catalog'

/** Pointer rest before a hover counts as intent. */
export const PLUGIN_PREFETCH_INTENT_MS = 150
/** Previews one Settings visit may fetch on hover; each is a git checkout. */
export const PLUGIN_PREFETCH_SESSION_CAP = 12

/**
 * Reads a plugin's files before its page opens, but only on hover intent: one read at a time, one
 * waiting (the latest hover wins, dropped when the pointer leaves), and capped per visit.
 */
export function usePluginHoverPrefetch(
  fetchPreview: (listing: PluginMarketplaceHostListing) => Promise<PluginPagePreview>
): {
  intend: (listing: PluginMarketplaceHostListing) => void
  cancel: () => void
} {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fetchedRef = useRef(new Set<string>())
  const readingRef = useRef(false)
  const waitingRef = useRef<(() => void) | null>(null)

  const cancel = useCallback(() => {
    waitingRef.current = null
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])
  useEffect(() => cancel, [cancel])

  const intend = useCallback(
    (listing: PluginMarketplaceHostListing) => {
      cancel()
      const key = `${listing.marketplaceSourceId}:${listing.pluginKey}:${listing.marketplaceCommit}`
      if (fetchedRef.current.has(key) || fetchedRef.current.size >= PLUGIN_PREFETCH_SESSION_CAP) {
        return
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        const read = (): void => {
          readingRef.current = true
          fetchedRef.current.add(key)
          void fetchPreview(listing).finally(() => {
            readingRef.current = false
            const next = waitingRef.current
            waitingRef.current = null
            next?.()
          })
        }
        if (readingRef.current) {
          waitingRef.current = read
        } else {
          read()
        }
      }, PLUGIN_PREFETCH_INTENT_MS)
    },
    [cancel, fetchPreview]
  )
  return { intend, cancel }
}
