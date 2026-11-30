import { useState, type ComponentProps, type SyntheticEvent } from 'react'
import { Animated, StyleSheet } from 'react-native'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { useMobilePanZoom, type MobilePanZoomViewerGestures } from './use-mobile-pan-zoom'

type Props = {
  uri: string | null
  label: string
  /** The drawing's own size; raster images measure themselves on load. */
  size?: PanZoomSize | null
  /** Let fit enlarge past natural size; vectors stay sharp. */
  upscale?: boolean
  onError?: () => void
  viewerGestures?: MobilePanZoomViewerGestures
  imageStyle?: ComponentProps<typeof Animated.View>['style']
}

// DOM elements, not RN views: pointer capture and touch-action are what make pinch work in Android's WebView.
export function MobilePanZoomImage({
  uri,
  label,
  size = null,
  upscale = false,
  onError,
  viewerGestures,
  imageStyle
}: Props) {
  const [loaded, setLoaded] = useState<{ uri: string; size: PanZoomSize } | null>(null)
  const content = size ?? (loaded?.uri === uri ? loaded.size : null)
  const panZoom = useMobilePanZoom(content, upscale, viewerGestures)

  const onLoad = (event: SyntheticEvent<HTMLImageElement>): void => {
    const { naturalWidth: width, naturalHeight: height } = event.currentTarget
    if (uri !== null && width > 0 && height > 0) {
      setLoaded({ uri, size: { width, height } })
    }
  }

  const image =
    uri === null ? null : (
      <img
        src={uri}
        alt={label}
        draggable={false}
        onLoad={onLoad}
        onError={onError}
        style={
          content && panZoom.offset
            ? {
                ...IMAGE_STYLE,
                left: panZoom.offset.x,
                top: panZoom.offset.y,
                width: content.width * panZoom.scale,
                height: content.height * panZoom.scale
              }
            : HIDDEN_IMAGE_STYLE
        }
      />
    )
  return (
    <div
      ref={panZoom.setCanvas}
      style={CANVAS_STYLE}
      aria-label={uri === null ? label : undefined}
      role={uri === null ? 'img' : undefined}
      {...panZoom.handlers}
    >
      {imageStyle ? (
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, imageStyle]}>
          {image}
        </Animated.View>
      ) : (
        image
      )}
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

const IMAGE_STYLE = { position: 'absolute', maxWidth: 'none', pointerEvents: 'none' } as const

const HIDDEN_IMAGE_STYLE = { ...IMAGE_STYLE, visibility: 'hidden' } as const
