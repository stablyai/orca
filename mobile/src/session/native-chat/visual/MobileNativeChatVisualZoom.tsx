import { useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { layout } from '../../../theme/mobile-theme'
import { useMobilePanZoom } from '../../../files/media/presentation/use-mobile-pan-zoom'
import { MOBILE_NATIVE_CHAT_VISUAL_INLINE_HEIGHT } from './mobile-native-chat-visual-host-document'
import { MobileNativeChatVisualFrame } from './MobileNativeChatVisualFrame'

type ZoomedVisualProps = {
  html: string
  hasLocalImages: boolean
  title: string
  /** The width the chat laid the visual out at, in CSS pixels. */
  layoutWidth: number
  onFailed: () => void
}

/** A full-screen view of a chat visual for reading small print: a second copy of the visual, laid
 *  out at the width the chat gave it and scaled as a whole by pinch, double tap and drag, so a
 *  diagram fitted to its width grows with the zoom instead of refitting to it. */
export function MobileNativeChatVisualZoom({
  layoutWidth,
  onClose,
  onAfterClose,
  ...visual
}: Omit<ZoomedVisualProps, 'layoutWidth'> & {
  /** Null while the view is closed. */
  layoutWidth: number | null
  onClose: () => void
  onAfterClose?: () => void
}) {
  return (
    <BottomDrawer
      visible={layoutWidth !== null}
      onClose={onClose}
      onAfterClose={onAfterClose}
      fillAvailable
      fullWidth
      contentScrollable={false}
    >
      <SheetHeader title={visual.title} onClose={onClose} />
      {layoutWidth !== null ? <ZoomedVisual {...visual} layoutWidth={layoutWidth} /> : null}
    </BottomDrawer>
  )
}

function ZoomedVisual({ html, hasLocalImages, title, layoutWidth, onFailed }: ZoomedVisualProps) {
  // The visual reports its own height once it lays out; until then the box keeps the chat's.
  const [layoutHeight, setLayoutHeight] = useState(MOBILE_NATIVE_CHAT_VISUAL_INLINE_HEIGHT)
  const content = useMemo(
    () => ({ width: layoutWidth, height: layoutHeight }),
    [layoutWidth, layoutHeight]
  )
  // Vectors stay sharp past the chat's size, so the fit may enlarge the visual.
  const { setCanvas, setImage, handlers, image } = useMobilePanZoom(
    content,
    true,
    undefined,
    null,
    true,
    true
  )
  const fitScale = image ? image.width / layoutWidth : 1

  return (
    <View style={styles.body}>
      {/* DOM elements, not RN views: pointer capture and touch-action are what make pinch work in Android's WebView. */}
      <div ref={setCanvas} style={CANVAS_STYLE} {...handlers}>
        <div ref={setImage} style={image ? { ...FITTED_BOX_STYLE, ...image } : HIDDEN_BOX_STYLE}>
          {/* Why: at the fitted size the visual would refit its width, so it keeps the chat's and is scaled to the fit. */}
          <div
            style={{
              ...FRAME_BOX_STYLE,
              width: layoutWidth,
              height: layoutHeight,
              transform: `scale(${fitScale})`
            }}
          >
            <MobileNativeChatVisualFrame
              html={html}
              hasLocalImages={hasLocalImages}
              title={title}
              mode="fullscreen"
              onFailed={onFailed}
              onContentHeight={setLayoutHeight}
            />
          </div>
        </div>
        {/* Why: a frame keeps every touch that lands on it, so this sheet takes them for the canvas. */}
        <div style={TOUCH_SHEET_STYLE} />
      </div>
    </View>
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

// The pan and zoom move this box, from its corner like the canvas offset.
const FITTED_BOX_STYLE = {
  position: 'absolute',
  left: 0,
  top: 0,
  transformOrigin: '0 0',
  pointerEvents: 'none'
} as const

const HIDDEN_BOX_STYLE = { ...FITTED_BOX_STYLE, visibility: 'hidden' } as const

// A column, so the frame's flex view fills the box.
const FRAME_BOX_STYLE = {
  display: 'flex',
  flexDirection: 'column',
  transformOrigin: '0 0'
} as const

const TOUCH_SHEET_STYLE = { position: 'absolute', inset: 0 } as const

const styles = StyleSheet.create({
  // Over the sheet's side margin, so a zoomed visual pans to the screen's edges.
  body: { flex: 1, marginHorizontal: -layout.groupInset }
})
