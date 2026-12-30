import { useState, useSyncExternalStore } from 'react'
import { useMediaQuery } from '@/hooks/use-media-query'
import { useNativeChatImageOriginal } from './native-chat-image-original'
import {
  NATIVE_CHAT_IMAGE_MAX_HEIGHT_PX,
  type NativeChatImageDimensions
} from './native-chat-image-reservation'
import { useNativeChatImageThumbnail } from './native-chat-image-thumbnail'
import type { ThumbnailGeometry } from './native-chat-image-thumbnail-codec'

/** Resizing the window redraws the pictures only when its width crosses one of these steps. */
const WIDTH_STEP_PX = 1024

function subscribeToResize(onChange: () => void): () => void {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}

function readWidthLimit(): number {
  const physicalWidth = window.innerWidth * window.devicePixelRatio
  return Math.max(1, Math.ceil(physicalWidth / WIDTH_STEP_PX)) * WIDTH_STEP_PX
}

function readDensity(): number {
  return window.devicePixelRatio
}

/** The physical pixels an inline picture can cover, kept current through zoom and screen changes. */
function useInlineImageGeometry(): { geometry: ThumbnailGeometry; density: number } {
  const density = useSyncExternalStore(subscribeToResize, readDensity)
  const targetWidth = useSyncExternalStore(subscribeToResize, readWidthLimit)
  // A move to another screen can change only the density, without a resize.
  useMediaQuery(`(resolution: ${density}dppx)`)
  return {
    geometry: {
      targetWidth,
      // Unrounded: the copy then rounds to the same pixels as the original's box.
      targetHeight: NATIVE_CHAT_IMAGE_MAX_HEIGHT_PX * density,
      crop: 'contain',
      lossless: true
    },
    density
  }
}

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
  const { geometry, density } = useInlineImageGeometry()
  const [rejectedOf, setRejectedOf] = useState<string>()
  const file = useNativeChatImageThumbnail(
    isFile ? src : undefined,
    isFile && src !== undefined,
    geometry,
    cacheKey,
    true
  )
  const other = useNativeChatImageOriginal(isFile ? undefined : src, undefined, true)
  if (!isFile) {
    return {
      original: other.src,
      preview: undefined,
      blocked: other.blocked,
      rejectPreview: () => {}
    }
  }
  // A changed file keeps its last picture until the new one is inspected.
  const original = file.src && (file.previousSrc ?? src)
  const preview =
    file.src && file.dimensions && rejectedOf !== original
      ? { src: file.src, size: file.dimensions, pixelPx: 1 / density }
      : undefined
  return { original, preview, blocked: file.blocked, rejectPreview: () => setRejectedOf(original) }
}
