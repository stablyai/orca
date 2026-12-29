import { useCallback, useState } from 'react'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { ArrowUpDown } from 'lucide-react-native'
import { spacing } from '../../theme/mobile-theme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { setDragReorderScrollEnabled } from '../../components/reorder/drag-reorder-scroll-lock'
import { TerminalShortcutSettings } from '../../terminal/shortcuts/settings/TerminalShortcutSettings'
import { SettingsNavBar, settingsScreenStylesSheet } from '../settings-screen-frame'
import { useThemedStyles } from '../../theme/themed-styles'

export default function TerminalKeysScreen() {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const [editing, setEditing] = useState(false)

  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const scrollHandler = useAnimatedScrollHandler(
    (event) => {
      scrollOffsetY.value = event.contentOffset.y
    },
    [scrollOffsetY]
  )
  // Toggle imperatively: rerendering during drag rebuilds row gestures and can cancel it.
  const handleDragActiveChange = useCallback(
    (active: boolean) => setDragReorderScrollEnabled(scrollRef, !active),
    [scrollRef]
  )

  return (
    <GestureHandlerRootView style={settingsScreenStyles.container}>
      <SafeAreaView style={settingsScreenStyles.container} edges={['top']}>
        <SettingsNavBar
          title={t('app.terminalSettings.keyRow', 'Key row')}
          onBack={() => router.back()}
          trailing={
            <NavBarButton
              icon={ArrowUpDown}
              active={editing}
              accessibilityLabel={
                editing
                  ? t('app.terminalSettings.doneReordering', 'Done reordering')
                  : t('app.terminalSettings.reorderKeys', 'Reorder keys')
              }
              onPress={() => setEditing((value) => !value)}
            />
          }
        />
        <Animated.ScrollView
          ref={scrollRef}
          contentContainerStyle={[
            settingsScreenStyles.scrollContent,
            { paddingBottom: insets.bottom + spacing.xl }
          ]}
          showsVerticalScrollIndicator={false}
          onScroll={scrollHandler}
          scrollEventThrottle={16}
          onContentSizeChange={(_width, height) => {
            scrollContentHeight.value = height
          }}
        >
          <TerminalShortcutSettings
            editing={editing}
            scrollRef={scrollRef}
            scrollOffsetY={scrollOffsetY}
            scrollContentHeight={scrollContentHeight}
            onDragActiveChange={handleDragActiveChange}
          />
        </Animated.ScrollView>
      </SafeAreaView>
    </GestureHandlerRootView>
  )
}
