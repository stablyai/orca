import type { ReactNode } from 'react'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton, NavBarButtonGroup } from '../../components/nav-bar/NavBarButton'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostDisplay, type HostDisplaySource } from '../../host-descriptors/use-host-display'

export function ShellChrome({
  host,
  onBackToHosts,
  children
}: {
  host: HostDisplaySource | null
  onBackToHosts?: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const hostTitle = useHostDisplay(host).title
  const showHeader = onBackToHosts !== undefined || host !== null
  return (
    <View style={styles.screen}>
      {showHeader ? (
        <View style={[styles.headerSafeArea, { paddingTop: insets.top }]}>
          <NavBar
            style={styles.headerBar}
            leading={
              onBackToHosts ? (
                <NavBarButton
                  icon={ChevronLeft}
                  accessibilityLabel={t('common.back', 'Back')}
                  onPress={onBackToHosts}
                />
              ) : undefined
            }
            title={host !== null ? hostTitle : undefined}
          />
        </View>
      ) : null}
      <View style={[styles.centered, { paddingBottom: insets.bottom }]}>{children}</View>
    </View>
  )
}

export function ShellWaitingChrome({
  onBackToHosts,
  children
}: {
  onBackToHosts?: () => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  // Float the back button over full-screen centering so ShellWaitingFrame matches ShellPageCover with zero jump.
  return (
    <View style={styles.screen}>
      {onBackToHosts ? (
        <View
          pointerEvents="box-none"
          style={[styles.floatingBack, { top: insets.top + spacing.sm }]}
        >
          <NavBarButtonGroup>
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={onBackToHosts}
            />
          </NavBarButtonGroup>
        </View>
      ) : null}
      <View style={styles.centered}>{children}</View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  headerSafeArea: {
    backgroundColor: colors.bgBase
  },
  headerBar: {
    borderBottomColor: 'transparent'
  },
  floatingBack: {
    position: 'absolute',
    left: spacing.md,
    zIndex: 1
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgBase,
    paddingHorizontal: spacing.xl
  }
}))
