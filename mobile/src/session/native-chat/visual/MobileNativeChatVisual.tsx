import {
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps
} from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Maximize2 } from 'lucide-react-native'
import type { NativeChatVisualDirective } from '#shared/native-chat/visuals/native-chat-visual-directive'
import { radii, spacing, typography, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'
import { MOBILE_NATIVE_CHAT_VISUAL_INLINE_HEIGHT } from './mobile-native-chat-visual-host-document'
import { MobileNativeChatVisualFrame } from './MobileNativeChatVisualFrame'
import { useMobileNativeChatVisual } from './use-mobile-native-chat-visual'
import {
  MobileNativeChatVisualBesideSheetContext,
  type MobileNativeChatVisualRender
} from './mobile-native-chat-visual-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { WaitSpinner } from '../../../components/feedback/WaitSpinner'

function MobileNativeChatVisualPlaceholder() {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.frame}>
      <WaitSpinner color={colors.textMuted} style={styles.placeholder} />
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

type VisualPage = Pick<
  ComponentProps<typeof MobileNativeChatVisualFrame>,
  'html' | 'hasLocalImages' | 'title' | 'onFailed'
>

function MobileNativeChatVisualDrawer({
  page,
  visible,
  onClose,
  onAfterClose
}: {
  page: VisualPage
  visible: boolean
  onClose: () => void
  onAfterClose?: () => void
}) {
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={onAfterClose}
      fillAvailable
      fullWidth
      contentScrollable={false}
    >
      <PageZoomRestoredOnClose />
      <SheetHeader title={page.title} onClose={onClose} />
      <MobileNativeChatVisualFrame {...page} mode="fullscreen" />
    </BottomDrawer>
  )
}

/** Opens as it mounts, for a sheet's host that draws it only while it is wanted. */
function OpenedMobileNativeChatVisualDrawer({
  page,
  done
}: {
  page: VisualPage
  done: () => void
}) {
  const [visible, setVisible] = useState(true)
  const close = useCallback(() => setVisible(false), [])
  const { onFailed } = page
  const failed = useCallback(() => {
    onFailed()
    setVisible(false)
  }, [onFailed])
  return (
    <MobileNativeChatVisualDrawer
      page={{ ...page, onFailed: failed }}
      visible={visible}
      onClose={close}
      onAfterClose={done}
    />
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
  const title = directive.title ?? t('chat.nativeChatVisual.defaultTitle', 'Visualization')
  const onFrameFailed = useCallback(() => {
    setFrameFailed(true)
    setFullscreen(false)
  }, [])
  const onRetry = useCallback(() => {
    setFrameFailed(false)
    retry()
  }, [retry])
  const drawBesideSheet = useContext(MobileNativeChatVisualBesideSheetContext)
  const closeFullscreen = useCallback(() => setFullscreen(false), [])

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
  const page: VisualPage = {
    html: state.html,
    hasLocalImages: state.hasLocalImages,
    title,
    onFailed: onFrameFailed
  }
  return (
    <View style={styles.frame}>
      <MobileNativeChatVisualFrame {...page} mode="inline" />
      <Pressable
        onPress={() =>
          drawBesideSheet
            ? drawBesideSheet((done) => (
                <OpenedMobileNativeChatVisualDrawer page={page} done={done} />
              ))
            : setFullscreen(true)
        }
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
      <MobileNativeChatVisualDrawer page={page} visible={fullscreen} onClose={closeFullscreen} />
    </View>
  )
})

// Long enough for the browser to apply the cap before it is lifted.
const CAP_MS = 300

const pageZoom = () => window.visualViewport?.scale ?? 1

/** A pinch in a frame zooms the whole page, and nothing else zooms it back. */
function PageZoomRestoredOnClose(): null {
  // Runs as the closed sheet leaves the page: Chromium applies the cap only with a layout.
  useLayoutEffect(() => {
    const opened = pageZoom()
    return () => {
      const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
      if (!viewport || pageZoom() <= opened) {
        return
      }
      // Script cannot set the zoom, but a cap pulls it down.
      const { content } = viewport
      viewport.content = `${content}, maximum-scale=${opened}`
      setTimeout(() => {
        viewport.content = content
      }, CAP_MS)
    }
  }, [])
  return null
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
    height: MOBILE_NATIVE_CHAT_VISUAL_INLINE_HEIGHT,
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
  }
}))
