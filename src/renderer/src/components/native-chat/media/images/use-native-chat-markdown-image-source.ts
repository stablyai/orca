import { useEffect, useLayoutEffect, useState } from 'react'
import { holdLocalImageUrl } from '@/components/editor/document-images/local-image-cache-pinning'
import {
  forgetImageReservation,
  imageReservationStyle,
  nativeChatImageReservable,
  rememberImageReservation,
  type NativeChatImageDimensions,
  type NativeChatImageReservation
} from './native-chat-image-reservation'
import {
  resolveNativeChatTileGeometry,
  useNativeChatImageThumbnail
} from './native-chat-image-thumbnail'

type UseNativeChatMarkdownImageSourceParams = {
  imageSrc: string | undefined
  failedSrc: string | undefined
  isLocal: boolean
  inlineExternal: boolean
  localImageStatus: string
  cacheKey: string | null | undefined
  visible: boolean
  leaseActive: boolean
  open: boolean
  heldOpenSrc: string | undefined
}

type ThumbnailSize = { width: number; height: number }

export function resolveNativeChatImageLoadDimensions(
  naturalWidth: number,
  naturalHeight: number,
  isDownscaledThumbnail: boolean,
  sourceSize: ThumbnailSize | undefined
): NativeChatImageDimensions {
  if (
    naturalWidth > 0 &&
    naturalHeight > 0 &&
    isDownscaledThumbnail &&
    sourceSize &&
    sourceSize.width > 0 &&
    sourceSize.height > 0
  ) {
    return { w: sourceSize.width, h: sourceSize.height }
  }
  return { w: naturalWidth, h: naturalHeight }
}

/** Manages thumbnail substitution, original-src fallback, and full-res blob ownership for inline chat images. */
export function useNativeChatMarkdownImageSource({
  imageSrc,
  failedSrc,
  isLocal,
  inlineExternal,
  localImageStatus,
  cacheKey,
  visible,
  leaseActive,
  open,
  heldOpenSrc
}: UseNativeChatMarkdownImageSourceParams): {
  renderedSrc: string | undefined
  validatedOriginalSrc: string | undefined
  liveOriginalSrc: string | undefined
  blocked: boolean
  previousSrc: string | undefined
  sourceSize: ThumbnailSize | undefined
  isDownscaledThumbnail: boolean
  decodedCurrent: boolean
  fallbackToOriginal: (url: string) => void
  markDecoded: (url: string, rendered: string) => void
} {
  const [decoded, setDecoded] = useState<{ cacheKey: string; src: string; renderedSrc: string }>()
  const [fallbackToOriginalSrc, setFallbackToOriginalSrc] = useState<string>()
  if (!leaseActive && isLocal && fallbackToOriginalSrc !== undefined) {
    setFallbackToOriginalSrc(undefined)
  }
  const candidateSrc = imageSrc === failedSrc ? undefined : imageSrc
  const thumbnailActive =
    (isLocal || inlineExternal ? leaseActive : visible) &&
    (Boolean(candidateSrc) || (isLocal && localImageStatus === 'loading'))
  const thumbnail = useNativeChatImageThumbnail(
    candidateSrc,
    thumbnailActive,
    resolveNativeChatTileGeometry('', 'object-contain', null),
    cacheKey ?? null
  )
  const validatedOriginalSrc =
    thumbnail.src && !thumbnail.blocked ? (thumbnail.previousSrc ?? candidateSrc) : undefined
  const renderedSrc =
    thumbnail.src && validatedOriginalSrc && fallbackToOriginalSrc === validatedOriginalSrc
      ? validatedOriginalSrc
      : thumbnail.src
  const isDownscaledThumbnail = Boolean(renderedSrc && renderedSrc !== validatedOriginalSrc)
  const decodedMatchesOriginal = Boolean(
    renderedSrc &&
    cacheKey &&
    decoded?.cacheKey === cacheKey &&
    decoded.src === validatedOriginalSrc
  )
  const decodedCurrent = decodedMatchesOriginal && decoded?.renderedSrc === renderedSrc
  // Keep decoded original ownership alive across thumbnail-to-original fallback so expired-grace blobs aren't revoked mid-load.
  const fallbackToDecodedOriginal =
    decodedMatchesOriginal && fallbackToOriginalSrc === validatedOriginalSrc
  if (decoded && !decodedCurrent && !fallbackToDecodedOriginal) {
    setDecoded(undefined)
  }
  const liveOriginalSrc =
    isLocal &&
    thumbnail.previousSrc &&
    !decodedCurrent &&
    !fallbackToDecodedOriginal &&
    heldOpenSrc !== validatedOriginalSrc
      ? undefined
      : validatedOriginalSrc
  // Claim viewer ownership on the full-res original only after decode or lightbox open; offscreen cards release it.
  const heldOriginalSrc =
    leaseActive &&
    (decodedCurrent || fallbackToDecodedOriginal || open) &&
    liveOriginalSrc?.startsWith('blob:')
      ? liveOriginalSrc
      : undefined
  useLayoutEffect(
    () => (heldOriginalSrc ? holdLocalImageUrl(heldOriginalSrc) : undefined),
    [heldOriginalSrc]
  )
  return {
    renderedSrc,
    validatedOriginalSrc,
    liveOriginalSrc,
    blocked: thumbnail.blocked,
    previousSrc: thumbnail.previousSrc,
    sourceSize: thumbnail.sourceSize,
    isDownscaledThumbnail,
    decodedCurrent,
    fallbackToOriginal: (url) => {
      setFallbackToOriginalSrc(url)
    },
    markDecoded: (url, rendered) => {
      if (cacheKey && url.startsWith('blob:')) {
        setDecoded({ cacheKey, src: url, renderedSrc: rendered })
      }
    }
  }
}

type UseNativeChatMarkdownImageFootprintParams = {
  src: string | undefined
  reservation: NativeChatImageReservation | undefined
  imageSrc: string | undefined
  failedSrc: string | undefined
  isLocal: boolean
  inlineExternal: boolean
  localSrc: string | undefined
  localImageStatus: string
  mediaSettled: boolean
  leaseActive: boolean
  renderedSrc: string | undefined
  blocked: boolean
}

/** Tracks the reserved box and failure latch across thumbnail loads and rereads. */
export function useNativeChatMarkdownImageFootprint({
  src,
  reservation,
  imageSrc,
  failedSrc,
  isLocal,
  inlineExternal,
  localSrc,
  localImageStatus,
  mediaSettled,
  leaseActive,
  renderedSrc,
  blocked
}: UseNativeChatMarkdownImageFootprintParams): {
  triggerStyle: React.CSSProperties | undefined
  triggerClassName: string | undefined
  recordLoad: (
    naturalWidth: number,
    naturalHeight: number,
    isDownscaledThumbnail: boolean,
    sourceSize: ThumbnailSize | undefined,
    loadedSrc: string | undefined
  ) => void
  recordFailure: () => void
} {
  const [footprint, setFootprint] = useState<NativeChatImageDimensions | undefined>(
    () => reservation?.dims
  )
  // Latched by a terminal failure until an image really loads, so a failing image never re-holds.
  const [released, setReleased] = useState(false)
  const [loadedDisplaySrc, setLoadedDisplaySrc] = useState<string | null>(null)
  if (loadedDisplaySrc !== null && loadedDisplaySrc !== renderedSrc) {
    setLoadedDisplaySrc(null)
  }
  const activeLocalFailed = Boolean(leaseActive && localSrc && localImageStatus === 'failed')
  // Resolution finished without a readable file: missing, a directory, or no link target.
  const settledWithoutFile = Boolean(leaseActive && mediaSettled && isLocal && !localSrc)
  const errored = imageSrc !== undefined && failedSrc === imageSrc
  const forget =
    activeLocalFailed ||
    settledWithoutFile ||
    Boolean(blocked && leaseActive && (localSrc || inlineExternal))
  if (footprint && forget) {
    setFootprint(undefined)
  }
  if (!released && (errored || blocked || forget)) {
    setReleased(true)
  }
  const reservationKey = reservation?.key
  useEffect(() => {
    if (forget && reservationKey) {
      forgetImageReservation(reservationKey)
    }
  }, [forget, reservationKey])
  const canHold = Boolean(reservation) || Boolean(footprint && (localSrc || inlineExternal))
  const held = canHold && !released && loadedDisplaySrc === null
  return {
    triggerStyle: held && footprint ? imageReservationStyle(footprint) : undefined,
    // Wrapping fallback text must not grow the held box and bring it back into view.
    triggerClassName: !held
      ? undefined
      : footprint
        ? '[contain:size] overflow-clip'
        : 'w-full h-24 overflow-clip',
    recordLoad: (naturalWidth, naturalHeight, isDownscaledThumbnail, sourceSize, loadedSrc) => {
      const { w, h } = resolveNativeChatImageLoadDimensions(
        naturalWidth,
        naturalHeight,
        isDownscaledThumbnail,
        sourceSize
      )
      setLoadedDisplaySrc(loadedSrc ?? null)
      if (w > 0 && h > 0) {
        setReleased(false)
        setFootprint({ w, h })
        if (reservationKey && nativeChatImageReservable(src)) {
          rememberImageReservation(reservationKey, w, h)
        }
      } else {
        // A dimensionless SVG cannot supply a box for the next visit.
        setReleased(true)
        setFootprint(undefined)
        if (reservationKey) {
          forgetImageReservation(reservationKey)
        }
      }
    },
    recordFailure: () => {
      setFootprint(undefined)
      setReleased(true)
      if (reservationKey) {
        forgetImageReservation(reservationKey)
      }
    }
  }
}
