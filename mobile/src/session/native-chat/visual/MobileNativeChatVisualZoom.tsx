import { useMemo, useState } from 'react'
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { spacing, typography, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useMobilePanZoom } from '../../../files/media/presentation/use-mobile-pan-zoom'
import { MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT } from './mobile-native-chat-visual-host-document'
import { MobileNativeChatVisualFrame } from './MobileNativeChatVisualFrame'

/** A full-screen view of a chat visual for reading small print: a second copy of the visual, laid
 *  out at the width the chat gave it and scaled as a whole by pinch, double tap and drag, so a
 *  diagram fitted to its width grows with the zoom instead of refitting to it. */
export function MobileNativeChatVisualZoom({
  html,
  hasLocalImages,
  title,
  layoutWidth,
  onClose,
  onFailed
}: {
  html: string
  hasLocalImages: boolean
  title: string
  /** The width the chat laid the visual out at, in CSS pixels. */
  layoutWidth: number
  onClose: () => void
  onFailed: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  // The visual reports its own height once it lays out; until then the box keeps the placeholder's.
  const [layoutHeight, setLayoutHeight] = useState(MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT)
  const content = useMemo(
    () => ({ width: layoutWidth, height: layoutHeight }),
    [layoutWidth, layoutHeight]
  )
  // Vectors stay sharp past the chat's size, so the fit may enlarge the visual.
  const panZoom = useMobilePanZoom(content, true)
  const { offset, scale } = panZoom

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle} numberOfLines={1}>
            {title}
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('common.close', 'Close')}
            hitSlop={8}
            style={({ pressed }) => [styles.closeButton, pressed && pressedStyle]}
          >
            <X size={18} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        </View>
        <View style={styles.sheetBody}>
          {/* DOM elements, not RN views: pointer capture and touch-action are what make pinch work in Android's WebView. */}
          <div ref={panZoom.setCanvas} style={CANVAS_STYLE} {...panZoom.handlers}>
            <div
              style={{
                ...FRAME_BOX_STYLE,
                width: layoutWidth,
                height: layoutHeight,
                ...(offset
                  ? { transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }
                  : { visibility: 'hidden' as const })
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
            {/* Why: a frame keeps every touch that lands on it, so this sheet takes them for the canvas. */}
            <div style={TOUCH_SHEET_STYLE} />
          </div>
        </View>
      </View>
    </Modal>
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

// A column, so the frame's flex view fills the box; scaled from its corner like the canvas offset.
const FRAME_BOX_STYLE = {
  position: 'absolute',
  left: 0,
  top: 0,
  display: 'flex',
  flexDirection: 'column',
  transformOrigin: '0 0',
  pointerEvents: 'none'
} as const

const TOUCH_SHEET_STYLE = { position: 'absolute', inset: 0 } as const

const stylesSheet = themedStyleSheet((colors) => ({
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  sheetBody: { flex: 1 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  sheetTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  },
  closeButton: { padding: spacing.xs }
}))
