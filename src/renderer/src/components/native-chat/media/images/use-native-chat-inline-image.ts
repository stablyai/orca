import { useState, useSyncExternalStore } from 'react'
import { watchDevicePixelRatio } from '@/lib/device-pixel-ratio-watch'
import { useNativeChatImageOriginal } from './native-chat-image-original'
import {
  NATIVE_CHAT_IMAGE_MAX_HEIGHT_PX,
  type NativeChatImageDimensions
} from './native-chat-image-reservation'
import { useNativeChatImageThumbnail } from './native-chat-image-thumbnail'

const densityListeners = new Set<() => void>()
let watchingDensity = false

/** One watcher for the window, however many pictures use it. */
function subscribeToDensity(onChange: () => void): () => void {
  if (!watchingDensity) {
    watchingDensity = true
    watchDevicePixelRatio(() => densityListeners.forEach((notify) => notify()))
  }
  densityListeners.add(onChange)
  return () => densityListeners.delete(onChange)
}

const subscribeToNothing = () => () => {}
const readDensity = () => window.devicePixelRatio

type InlineImagePreview = {
  src: string
  /** The original's size, which the layout keeps. */
  size: NativeChatImageDimensions
  /** One screen pixel in CSS pixels. */
  pixelPx: number
}

/** The original an inline picture stands for, and for a large file the small copy to paint for it. */
export function useNativeChatInlineImage(
  src: string | undefined,
  isFile: boolean,
  cacheKey: string | null
): {
  original: string | undefined
  preview: InlineImagePreview | undefined
  blocked: boolean
  /** The copy did not load: paint the inspected original instead. */
  rejectPreview: () => void
} {
  const active = isFile && src !== undefined
  const density = useSyncExternalStore(
    active ? subscribeToDensity : subscribeToNothing,
    readDensity
  )
  const [rejectedOf, setRejectedOf] = useState<string>()
  const file = useNativeChatImageThumbnail(
    isFile ? src : undefined,
    active,
    {
      // Only the height limits the copy, so resizing the window never makes another one.
      targetWidth: Infinity,
      // Unrounded: the copy then rounds to the same pixels as the original's box.
      targetHeight: NATIVE_CHAT_IMAGE_MAX_HEIGHT_PX * density,
      crop: 'contain',
      inline: true
    },
    cacheKey,
    true
  )
  const other = useNativeChatImageOriginal(isFile ? undefined : src, undefined, true)
  // A changed file keeps its last picture until the new one is inspected.
  const original = other.src ?? (file.src && (file.previousSrc ?? src))
  const preview =
    file.src && file.dimensions && rejectedOf !== original
      ? { src: file.src, size: file.dimensions, pixelPx: 1 / density }
      : undefined
  return {
    original,
    preview,
    blocked: file.blocked || other.blocked,
    rejectPreview: () => setRejectedOf(original)
  }
}
