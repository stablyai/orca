import { memo, useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { Maximize2, X, ZoomIn } from 'lucide-react-native'
import type { NativeChatVisualDirective } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { radii, spacing, typography, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT } from './mobile-native-chat-visual-host-document'
import { MobileNativeChatVisualFrame } from './MobileNativeChatVisualFrame'
import { MobileNativeChatVisualZoom } from './MobileNativeChatVisualZoom'
import { useMobileNativeChatVisualFrameGrant } from './use-mobile-native-chat-visual-frame-grant'
import { useMobileNativeChatVisual } from './use-mobile-native-chat-visual'
import type { MobileNativeChatVisualRender } from './mobile-native-chat-visual-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

function MobileNativeChatVisualPlaceholder() {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.frame, styles.placeholder]}>
      <ActivityIndicator size="small" color={colors.textMuted} />
    </View>
  )
}

export function useMobileNativeChatVisualRenderer(
  source: MobileNativeChatVisualSource | null
): MobileNativeChatVisualRender | null {
  return useMemo(
    () =>
      source
        ? (directive) => <MobileNativeChatVisual directive={directive} source={source} />
        : null,
    [source]
  )
}

export const MobileNativeChatVisual = memo(function MobileNativeChatVisual({
  directive,
  source
}: {
  directive: NativeChatVisualDirective
  source: MobileNativeChatVisualSource
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { state, retry } = useMobileNativeChatVisual(source, directive.file)
  const [frameFailed, setFrameFailed] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  // The width the chat gives the frame, and the one the zoom view lays it out at while open.
  const [inlineWidth, setInlineWidth] = useState(0)
  const [zoomWidth, setZoomWidth] = useState<number | null>(null)
  // A sealed frame cannot tell its height, so the zoom view could not show all of it.
  const canZoom = useMobileNativeChatVisualFrameGrant() && inlineWidth > 0
  const title = directive.title ?? t('chat.nativeChatVisual.defaultTitle', 'Visualization')
  const onFrameFailed = useCallback(() => {
    setFrameFailed(true)
    setFullscreen(false)
    setZoomWidth(null)
  }, [])
  const onRetry = useCallback(() => {
    setFrameFailed(false)
    retry()
  }, [retry])
  const closeFullscreen = useCallback(() => setFullscreen(false), [])
  const closeZoom = useCallback(() => setZoomWidth(null), [])

  if (state.kind === 'loading') {
    return <MobileNativeChatVisualPlaceholder />
  }
  if (state.kind === 'unavailable' || frameFailed) {
    return (
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t('chat.nativeChatVisual.unavailable', 'Visualization unavailable')}
        accessibilityHint={t('chat.nativeChatVisual.retryHint', 'Tries to load it again')}
        style={({ pressed }) => [styles.unavailable, pressed && pressedStyle]}
      >
        <Text style={styles.unavailableText}>
          {t('chat.nativeChatVisual.unavailable', 'Visualization unavailable')}
        </Text>
      </Pressable>
    )
  }
  return (
    <View style={styles.frame}>
      <View onLayout={(event) => setInlineWidth(event.nativeEvent.layout.width)}>
        <MobileNativeChatVisualFrame
          html={state.html}
          hasLocalImages={state.hasLocalImages}
          title={title}
          mode="inline"
          onFailed={onFrameFailed}
        />
      </View>
      {canZoom ? (
        <Pressable
          onPress={() => setZoomWidth(inlineWidth)}
          accessibilityRole="button"
          accessibilityLabel={t('chat.nativeChatVisual.openZoom', 'View {{title}} larger', {
            title
          })}
          hitSlop={8}
          style={({ pressed }) => [styles.openButton, styles.zoomButton, pressed && pressedStyle]}
        >
          <ZoomIn size={14} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      ) : null}
      <Pressable
        onPress={() => setFullscreen(true)}
        accessibilityRole="button"
        accessibilityLabel={t(
          'chat.nativeChatVisual.openFullscreen',
          'Open {{title}} full screen',
          {
            title
          }
        )}
        hitSlop={8}
        style={({ pressed }) => [styles.openButton, pressed && pressedStyle]}
      >
        <Maximize2 size={14} color={colors.textSecondary} strokeWidth={2.2} />
      </Pressable>
      {fullscreen ? (
        <MobileNativeChatVisualFullscreen
          html={state.html}
          hasLocalImages={state.hasLocalImages}
          title={title}
          onClose={closeFullscreen}
          onFailed={onFrameFailed}
        />
      ) : null}
      {zoomWidth !== null ? (
        <MobileNativeChatVisualZoom
          html={state.html}
          hasLocalImages={state.hasLocalImages}
          title={title}
          layoutWidth={zoomWidth}
          onClose={closeZoom}
          onFailed={onFrameFailed}
        />
      ) : null}
    </View>
  )
})

function MobileNativeChatVisualFullscreen({
  html,
  hasLocalImages,
  title,
  onClose,
  onFailed
}: {
  html: string
  hasLocalImages: boolean
  title: string
  onClose: () => void
  onFailed: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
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
          <MobileNativeChatVisualFrame
            html={html}
            hasLocalImages={hasLocalImages}
            title={title}
            mode="fullscreen"
            onFailed={onFailed}
          />
        </View>
      </View>
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  frame: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    marginBottom: spacing.sm,
    overflow: 'hidden',
    // The page sets body{margin:0}; this inset keeps its content off the border, in the page's own colour.
    padding: spacing.md,
    backgroundColor: colors.bgBase
  },
  placeholder: {
    height: MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unavailable: { marginBottom: spacing.sm, paddingVertical: spacing.xs },
  unavailableText: { color: colors.textMuted, fontSize: typography.metaSize },
  openButton: {
    position: 'absolute',
    top: spacing.xs,
    right: spacing.xs,
    width: 28,
    height: 28,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.chatPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  // Beside the full-screen button, one button width and a gap to its left.
  zoomButton: { right: spacing.xs * 2 + 28 },
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  sheetBody: { flex: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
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
