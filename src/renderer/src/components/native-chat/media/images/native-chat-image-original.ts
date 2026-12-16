import { useCallback, useEffect, useState } from 'react'
import {
  generateThumbnailWithSlot,
  needsNativeChatImageInspection
} from './native-chat-image-thumbnail-queue'

/** A file reread can replace the blob URL after its tile joined the viewer. */
export function useNativeChatImageOriginal(
  src: string | undefined,
  validatedSrc?: string
): { src: string | undefined; blocked: boolean } {
  const pending = src !== validatedSrc && needsNativeChatImageInspection(src) ? src : undefined
  const [result, setResult] = useState<{ src: string; blocked: boolean }>()
  if (result && result.src !== pending) {
    setResult(undefined)
  }
  useEffect(() => {
    if (!pending) {
      return
    }
    const controller = new AbortController()
    void generateThumbnailWithSlot(pending, null, controller.signal).then(({ blocked }) => {
      if (!controller.signal.aborted) {
        setResult({ src: pending, blocked })
      }
    })
    return () => controller.abort()
  }, [pending])
  if (pending && result?.src !== pending) {
    return { src: undefined, blocked: false }
  }
  const blocked = Boolean(pending && result?.blocked)
  return { src: blocked ? undefined : src, blocked }
}

/** Only an original its tile has checked can join a new preview or gallery capture. */
export function useNativeChatImagePreviews() {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(() => new Map())
  const register = useCallback((key: string, src: string) => {
    setPreviews((current) => new Map(current).set(key, src))
    return () => {
      setPreviews((current) => {
        const next = new Map(current)
        next.delete(key)
        return next
      })
    }
  }, [])
  return { previews, register }
}
