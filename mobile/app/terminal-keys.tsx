import { useCallback, useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { useRouter } from 'expo-router'
import { ArrowUpDown } from 'lucide-react-native'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { IconButton } from '../src/ui/components/IconButton'
import { View } from '../src/ui/primitives'
import { setDragReorderScrollEnabled } from '../src/components/reorder/drag-reorder-scroll-lock'
import { TerminalShortcutSettings } from '../src/terminal/shortcuts/settings/TerminalShortcutSettings'
import { SettingsNavBar } from '../src/settings/settings-screen-frame'

// Gesture Handler's root takes no className; it only has to fill the screen.
const GESTURE_ROOT_STYLE = { flex: 1 }

export default function TerminalKeysScreen() {
  const t = useMobileTranslation()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const [editing, setEditing] = useState(false)

  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const scrollHandler = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = event.contentOffset.y
  })
  // Toggle imperatively: rerendering during drag rebuilds row gestures and can cancel it.
  const handleDragActiveChange = useCallback(
    (active: boolean) => setDragReorderScrollEnabled(scrollRef, !active),
    [scrollRef]
  )

  return (
    <GestureHandlerRootView style={GESTURE_ROOT_STYLE}>
      <View className="flex-1 bg-background-grouped" style={{ paddingTop: insets.top }}>
        <SettingsNavBar
          title={t('app.terminalSettings.keyRow', 'Key row')}
          onBack={() => router.back()}
          trailing={
            <IconButton
              icon={ArrowUpDown}
              selected={editing}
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
          // The 16 screen margin, as SettingsScreen's content.
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 8,
            paddingBottom: insets.bottom + 24
          }}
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
      </View>
    </GestureHandlerRootView>
  )
}
