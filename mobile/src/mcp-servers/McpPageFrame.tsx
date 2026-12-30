// One MCP servers page: Back, the centred title over its subtitle, and the grouped content on the
// grey page under the bar's hairline, as every other bar draws it.
import { useEffect, type ReactNode } from 'react'
import { ScrollView, View } from 'react-native'
import { RefreshControl } from '../components/list/RefreshControl'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { settingsScreenStylesSheet } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

export function McpPageFrame(props: {
  title: string
  subtitle?: string
  /** Absent where the page has nothing to go back to, such as a Home tab. */
  onBack?: () => void
  trailing?: ReactNode
  /** An offline or reconnecting line pinned directly under the nav bar. */
  banner?: ReactNode
  /** Pull-to-refresh handler for scrollable lists. */
  refreshing?: boolean
  onRefresh?: () => void
  /** False while a pull has nothing to read from, e.g. offline. */
  canRefresh?: boolean
  /** A centred loading or empty state fills the space under the bar. */
  fill?: boolean
  /** A bar pinned under the content, such as Sign in; the content scrolls clear of it. */
  footer?: ReactNode
  /** How tall the footer stands, 0 without one, for what floats over the page. */
  onFooterHeight?: (height: number) => void
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  return (
    <View style={styles.page}>
      <SafeAreaView edges={['top']} style={styles.page}>
        <NavBar
          grouped
          style={styles.bar}
          leading={
            props.onBack ? (
              <NavBarButton
                icon={ChevronLeft}
                accessibilityLabel={t('common.back', 'Back')}
                onPress={props.onBack}
              />
            ) : undefined
          }
          title={props.title}
          subtitle={props.subtitle || undefined}
          trailing={props.trailing}
        />
        {props.banner}
        <ScrollView
          contentContainerStyle={[
            settingsScreenStyles.scrollContent,
            props.fill && settingsScreenStyles.fill,
            { paddingBottom: insets.bottom + (props.footer ? 96 : spacing.xl) }
          ]}
          refreshControl={
            props.onRefresh ? (
              <RefreshControl
                refreshing={props.refreshing ?? false}
                onRefresh={props.onRefresh}
                enabled={props.canRefresh}
                tintColor={colors.textSecondary}
                colors={[colors.textSecondary]}
              />
            ) : undefined
          }
          showsVerticalScrollIndicator={false}
        >
          {props.children}
        </ScrollView>
      </SafeAreaView>
      {props.footer ? <Footer onHeight={props.onFooterHeight}>{props.footer}</Footer> : null}
    </View>
  )
}

function Footer(props: { onHeight?: (height: number) => void; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const insets = useSafeAreaInsets()
  const { onHeight } = props
  useEffect(() => () => onHeight?.(0), [onHeight])
  return (
    <View
      style={[styles.footer, { paddingBottom: insets.bottom + spacing.sm }]}
      onLayout={(event) => onHeight?.(event.nativeEvent.layout.height)}
    >
      {props.children}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  bar: { backgroundColor: colors.sheetSurface },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    backgroundColor: colors.sheetSurface
  }
}))
