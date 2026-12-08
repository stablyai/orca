import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useEffect, useMemo, useState } from 'react'
import { Animated, Easing, PanResponder, StyleSheet, useWindowDimensions } from 'react-native'
import { BOTTOM_DRAWER_SHOW_DURATION_MS } from '../components/bottom-drawer/bottom-drawer-constants'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import {
  DownloadProgressBar,
  downloadedMegabytesCaption
} from '../mobile-web-shell/presentation/DownloadProgressBar'
import type { ShellOverlayDownload } from '../mobile-web-shell/presentation/shell-overlay-load'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { cn, Pressable, View } from '../ui/primitives'

const CANCEL_DRAG_DISTANCE = 40
// Longer than the page cover's fade: the overlay WebView itself is still taking its first frames.
const EXIT_FADE_MS = 220

// Render in the loading WebView’s window: a native Modal stalls the page behind it. Fade only after the page paints its own drawer; backdrop/drag/Back cancel.
export function NewWorkspaceLoadingDrawer({
  visible,
  download,
  onCancel
}: {
  visible: boolean
  download: ShellOverlayDownload | null
  onCancel: () => void
}) {
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const { isWideLayout, modalMaxWidth } = useResponsiveLayout()
  const { height: screenHeight } = useWindowDimensions()
  const [progress] = useState(() => new Animated.Value(0))
  const [presence] = useState(() => new Animated.Value(1))
  const dragToCancel = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy > CANCEL_DRAG_DISTANCE) {
            onCancel()
          }
        }
      }),
    [onCancel]
  )
  useEffect(() => {
    // Ease the exit fade while the shown WebView takes its first frames with the page drawer underneath.
    const animation = visible
      ? Animated.timing(progress, {
          toValue: 1,
          duration: BOTTOM_DRAWER_SHOW_DURATION_MS,
          useNativeDriver: true
        })
      : Animated.timing(presence, {
          toValue: 0,
          duration: EXIT_FADE_MS,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true
        })
    if (visible) {
      presence.setValue(1)
    }
    animation.start()
    return () => animation.stop()
  }, [presence, progress, visible])
  const slide = progress.interpolate({ inputRange: [0, 1], outputRange: [screenHeight, 0] })
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { opacity: presence }]}
      pointerEvents={visible ? 'auto' : 'none'}
      testID="new-workspace-loading-drawer"
    >
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: progress }]}>
        <Pressable
          className="absolute inset-0 bg-overlay"
          onPress={onCancel}
          accessibilityLabel={t('common.cancel', 'Cancel')}
        />
      </Animated.View>
      {/* Paper Sheet chrome: popover, 28 top corners, a 32×4 grabber in a 20 row, no shadow. */}
      <View
        className={cn('flex-1 justify-end', isWideLayout && 'items-center')}
        style={{ paddingLeft: insets.left, paddingRight: insets.right }}
        pointerEvents="box-none"
      >
        <Animated.View
          style={{
            width: '100%',
            maxWidth: isWideLayout ? modalMaxWidth : undefined,
            transform: [{ translateY: slide }]
          }}
          {...dragToCancel.panHandlers}
        >
          <View
            className="rounded-t-xl bg-popover px-4"
            style={{ paddingBottom: insets.bottom + 16 }}
          >
            <View className="h-5 items-center pt-2">
              <View className="h-1 w-8 rounded-full bg-input" />
            </View>
            <View className="h-24 items-center justify-center gap-2">
              {download === null ? (
                <View
                  accessible
                  accessibilityRole="progressbar"
                  accessibilityLabel={t('newWorkspace.loadingDrawer.loading', 'Loading')}
                >
                  <Spinner />
                </View>
              ) : (
                <DownloadProgress download={download} />
              )}
            </View>
          </View>
        </Animated.View>
      </View>
    </Animated.View>
  )
}

function DownloadProgress({ download }: { download: ShellOverlayDownload }) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  return (
    <>
      <DownloadProgressBar
        feed={download.feed}
        receivedBytes={download.receivedBytes}
        totalBytes={download.totalBytes}
        accessibilityLabel={t('newWorkspace.loadingDrawer.downloading', 'Downloading')}
      />
      <Text variant="caption" tone="muted" className="tabular-nums">
        {t('newWorkspace.loadingDrawer.downloadProgress', 'Downloading… {{progress}}', {
          progress: downloadedMegabytesCaption(
            download.receivedBytes,
            download.totalBytes,
            t,
            intlLocale
          )
        })}
      </Text>
    </>
  )
}
