import { useEffectEvent, useLayoutEffect, useState, type Ref, type SyntheticEvent } from 'react'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import {
  useMobilePanZoom,
  type MobilePanZoomInsets,
  type MobilePanZoomSwipe
} from './use-mobile-pan-zoom'

type Props = {
  /** Null draws no image and leaves the surface, so a set can still be swiped. */
  uri: string | null
  label: string
  /** The drawing's own size; raster images measure themselves on load. */
  size?: PanZoomSize | null
  /** Let fit enlarge past natural size; vectors stay sharp. */
  upscale?: boolean
  insets?: MobilePanZoomInsets
  /** In a set of images: a sideways swipe at fit steps through it. */
  swipe?: MobilePanZoomSwipe | null
  /** False once another image takes its place. */
  active?: boolean
  /** What slides as a step brings the image in or takes it out; the surface under the finger stays. */
  slideRef?: Ref<HTMLDivElement>
  onLoad?: () => void
  /** The image has been measured and laid out. */
  onPlaced?: () => void
  onError?: () => void
}

// DOM elements, not RN views: pointer capture and touch-action are what make pinch work in Android's WebView.
export function MobilePanZoomImage({
  uri,
  label,
  size = null,
  upscale = false,
  insets,
  swipe,
  active,
  slideRef,
  onLoad: onLoaded,
  onPlaced,
  onError
}: Props) {
  const [loaded, setLoaded] = useState<{ uri: string; size: PanZoomSize } | null>(null)
  const content = size ?? (loaded?.uri === uri ? loaded.size : null)
  const panZoom = useMobilePanZoom(content, upscale, insets, swipe, active)

  const placed = panZoom.image !== null
  const report = useEffectEvent(() => onPlaced?.())
  useLayoutEffect(() => {
    if (placed) {
      report()
    }
  }, [placed])

  const onLoad = (event: SyntheticEvent<HTMLImageElement>): void => {
    const { naturalWidth: width, naturalHeight: height } = event.currentTarget
    if (uri && width > 0 && height > 0) {
      setLoaded({ uri, size: { width, height } })
    }
    onLoaded?.()
  }

  return (
    <div ref={panZoom.setCanvas} style={CANVAS_STYLE} {...panZoom.handlers}>
      <div ref={slideRef} style={SLIDE_STYLE}>
        {uri ? (
          <img
            ref={panZoom.setImage}
            src={uri}
            alt={label}
            draggable={false}
            onLoad={onLoad}
            onError={onError}
            style={panZoom.image ? { ...IMAGE_STYLE, ...panZoom.image } : HIDDEN_IMAGE_STYLE}
          />
        ) : null}
      </div>
    </div>
  )
}

const CANVAS_STYLE = {
  position: 'relative',
  flex: 1,
  width: '100%',
  height: '100%',
  overflow: 'hidden',
  touchAction: 'none',
  userSelect: 'none'
} as const

const SLIDE_STYLE = {
  width: '100%',
  height: '100%',
  transformOrigin: '0 0',
  pointerEvents: 'none'
} as const

const IMAGE_STYLE = {
  position: 'absolute',
  top: 0,
  left: 0,
  maxWidth: 'none',
  transformOrigin: '0 0',
  pointerEvents: 'none'
} as const

const HIDDEN_IMAGE_STYLE = { ...IMAGE_STYLE, visibility: 'hidden' } as const
