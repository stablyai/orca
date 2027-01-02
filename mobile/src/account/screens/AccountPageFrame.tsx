import { ChevronLeft } from 'lucide-react-native'
import { useRef, type ReactNode } from 'react'
import { ScrollView, View, type ScrollViewInstance } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileSessionKeyboardLift } from '../../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** A full screen outside the tabs, its buttons at the foot. It scrolls as one, for large text and landscape. */
export function AccountPageFrame({
  onBack,
  header,
  centred = false,
  onTouchStart,
  foot,
  children,
  backdrop
}: {
  onBack?: () => void
  /** In place of the bar with Back. */
  header?: ReactNode
  /** Centres the content above the foot. */
  centred?: boolean
  onTouchStart?: () => void
  foot: ReactNode
  children: ReactNode
  /** Drawn behind the whole screen, the header included. */
  backdrop?: ReactNode
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const insets = useSafeAreaInsets()
  const keyboardLift = useMobileSessionKeyboardLift(insets.bottom)
  const scroll = useRef<ScrollViewInstance>(null)
  return (
    // Without Back there is no field either, and nothing scrolls under the system's bar.
    <SafeAreaView style={styles.container} edges={onBack ? ['top'] : ['top', 'bottom']}>
      {backdrop}
      {onBack ? (
        <NavBar
          grouped
          style={styles.bar}
          leading={
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={onBack}
            />
          }
        />
      ) : (
        header
      )}
      <ScrollView
        ref={scroll}
        style={{ marginBottom: keyboardLift }}
        // A keyboard on a short screen would otherwise cover the field it opened for.
        onLayout={() => (keyboardLift > 0 ? scroll.current?.scrollToEnd() : undefined)}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: (onBack ? insets.bottom : 0) + spacing.md }
        ]}
        onTouchStart={onTouchStart}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
      >
        <View style={[styles.body, centred && styles.centred]}>{children}</View>
        {foot}
      </ScrollView>
    </SafeAreaView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: { flex: 1, backgroundColor: colors.groupedPage },
  bar: { borderBottomColor: 'transparent' },
  content: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    paddingHorizontal: spacing.xl
  },
  body: { flexGrow: 1 },
  centred: { alignItems: 'center', justifyContent: 'center', paddingVertical: spacing.xl }
}))
