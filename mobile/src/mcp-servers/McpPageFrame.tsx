// One MCP servers page: Back, the centred title over its subtitle, and the grouped content on the
// grouped page under the bar's hairline, as every other bar draws it.
import type { ReactNode } from 'react'
import { RefreshControl } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBar } from '../components/nav-bar/NavBar'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { IconButton } from '../ui/components/IconButton'
import { ScrollView, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'

export function McpPageFrame(props: {
  title: string
  subtitle?: string
  onBack: () => void
  trailing?: ReactNode
  /** An offline or reconnecting line pinned directly under the nav bar. */
  banner?: ReactNode
  /** Pull-to-refresh handler for scrollable lists. */
  refreshing?: boolean
  onRefresh?: () => void
  /** A centred loading or empty state fills the space under the bar. */
  fill?: boolean
  /** A BottomToolbar pinned under the content, such as Sign in. */
  footer?: ReactNode
  children: ReactNode
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  return (
    <View className="flex-1 bg-background-grouped" style={{ paddingTop: insets.top }}>
      {/* Kept NavBar: Bar has no subtitle line for the host or server under the title. */}
      <NavBar
        grouped
        style={{ backgroundColor: colors.backgroundGrouped }}
        leading={
          <IconButton
            icon={ChevronLeft}
            accessibilityLabel={t('common.back', 'Back')}
            onPress={props.onBack}
          />
        }
        title={props.title}
        subtitle={props.subtitle || undefined}
        trailing={props.trailing}
      />
      {props.banner}
      <ScrollView
        className="flex-1"
        contentContainerClassName={props.fill ? 'grow' : undefined}
        contentContainerStyle={{ paddingBottom: (props.footer ? 0 : insets.bottom) + 24 }}
        refreshControl={
          props.onRefresh ? (
            <RefreshControl
              refreshing={props.refreshing ?? false}
              onRefresh={props.onRefresh}
              tintColor={colors.mutedForeground}
              colors={[colors.mutedForeground]}
            />
          ) : undefined
        }
        showsVerticalScrollIndicator={false}
      >
        {props.children}
      </ScrollView>
      {props.footer}
    </View>
  )
}
