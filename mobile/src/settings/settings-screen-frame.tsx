import {
  Children,
  isValidElement,
  use,
  useCallback,
  useRef,
  type ComponentRef,
  type ReactNode
} from 'react'
import { Animated, StyleSheet, type HostInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronLeft } from 'lucide-react-native'
import { NavBarButtonOnSheetContext } from '../components/nav-bar/NavBarButton'
import { useCollapsingTitle } from '../components/nav-bar/PageTitle'
import { LIST_ROW_PADDING } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import type { BarOpacity } from '../ui/components/Bar'
import { LargeTitle } from '../ui/components/Bar'
import { IconButton } from '../ui/components/IconButton'
import { ListRow, ListRowSeparatorContext } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { Text } from '../ui/components/Text'
import { cn, View } from '../ui/primitives'

type SettingsNavBarProps = {
  title: string
  onBack: () => void
  /** At most two icon buttons. */
  trailing?: ReactNode
  /** Replaces the title, e.g. a title button that picks a computer. */
  center?: ReactNode
  /** Set by SettingsScreen: the inline title shows once the large title folds under the bar. */
  titleOpacity?: BarOpacity
  /** Shown only while content is scrolled under the bar. */
  hairline?: boolean | BarOpacity
}

// Paper's Bar row (44, 88 symbol sides) drawn on the grouped page, which Bar's surfaces don't cover.
export function SettingsNavBar({
  title,
  onBack,
  trailing,
  center,
  titleOpacity,
  hairline = false
}: SettingsNavBarProps) {
  const t = useMobileTranslation()
  const hairlineOpacity = typeof hairline === 'boolean' ? (hairline ? 1 : 0) : hairline
  return (
    <NavBarButtonOnSheetContext.Provider value>
      <View className="bg-background-grouped">
        <View className="h-11 flex-row items-center px-1">
          <View className="w-22 flex-row items-center">
            <IconButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={onBack}
            />
          </View>
          <View className="min-w-0 flex-1 basis-0 items-center">
            {center ?? (
              <Animated.View
                style={titleOpacity === undefined ? undefined : { opacity: titleOpacity }}
              >
                <Text
                  variant="headline"
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  accessibilityRole="header"
                  className="text-center"
                >
                  {title}
                </Text>
              </Animated.View>
            )}
          </View>
          <View className="w-22 flex-row items-center justify-end">{trailing}</View>
        </View>
        <Animated.View style={{ opacity: hairlineOpacity }} pointerEvents="none">
          <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
        </Animated.View>
      </View>
    </NavBarButtonOnSheetContext.Provider>
  )
}

/** Paper's Settings page: the grouped background, a 44 bar row, a large title that folds into it, then inset grouped sections. */
export function SettingsScreen({
  title,
  onBack,
  trailing,
  children,
  overlays,
  fillContent = false,
  rootRef
}: Omit<SettingsNavBarProps, 'titleOpacity' | 'hairline'> & {
  children: ReactNode
  /** The page's root view, e.g. for a route that measures it. */
  rootRef?: (node: HostInstance | null) => void
  /** Lets a centred loading or empty state fill the space under the bar. */
  fillContent?: boolean
  /** Sheets and pickers, kept outside the scroll view so their backdrop covers the screen. */
  overlays?: ReactNode
}) {
  const insets = useSafeAreaInsets()
  const scrollRef = useRef<ComponentRef<typeof Animated.ScrollView> | null>(null)
  const scrollTo = useCallback(
    (offset: number) => scrollRef.current?.scrollTo({ y: offset, animated: true }),
    []
  )
  const collapsing = useCollapsingTitle(scrollTo)
  return (
    <View ref={rootRef} className="flex-1 bg-background-grouped" style={{ paddingTop: insets.top }}>
      <SettingsNavBar
        title={title}
        onBack={onBack}
        trailing={trailing}
        titleOpacity={collapsing.barTitleOpacity}
        hairline={collapsing.barDividerOpacity}
      />
      <Animated.ScrollView
        ref={scrollRef}
        onScroll={collapsing.onScroll}
        scrollEventThrottle={16}
        {...collapsing.touchHandlers}
        contentContainerStyle={{
          flexGrow: fillContent ? 1 : undefined,
          paddingBottom: insets.bottom + 24
        }}
        showsVerticalScrollIndicator={false}
      >
        <LargeTitle title={title} onLayout={collapsing.onTitleLayout} />
        {/* The 16 screen margin; sections and notes inside keep their own insets from it. */}
        <View className={cn('px-4', fillContent && 'flex-1')}>{children}</View>
      </Animated.ScrollView>
      {overlays}
    </View>
  )
}

/** A labelled inset grouped section, with an optional footer under it. */
export function SettingsSection({
  title,
  footer,
  first = false,
  separatorInset = LIST_ROW_PADDING,
  radioGroup = false,
  trailing,
  children
}: {
  title?: string
  /** Beside the title, e.g. a compact action for the whole group. */
  trailing?: ReactNode
  /** Explains the group; a string becomes a footer, anything else renders as is. */
  footer?: ReactNode
  /** The first section on the screen sits closer to the title. */
  first?: boolean
  /** Where hairlines start under children that aren't a Paper ListRow. */
  separatorInset?: number
  /** The rows are one pick-one choice. */
  radioGroup?: boolean
  children: ReactNode
}) {
  const rows = Children.toArray(children)
    .filter(isValidElement)
    .map((row) =>
      row.type !== ListRow ? (
        <LegacyRowHairline key={String(row.key)} inset={separatorInset}>
          {row}
        </LegacyRowHairline>
      ) : (
        row
      )
    )
  const headerWithTrailing = trailing !== undefined && title !== undefined
  return (
    <View accessibilityRole={radioGroup ? 'radiogroup' : undefined}>
      {headerWithTrailing ? (
        <View className={cn('flex-row items-center gap-2 px-4 pb-2', first ? 'pt-4' : 'pt-6')}>
          <Text
            variant="footnote"
            tone="muted"
            accessibilityRole="header"
            numberOfLines={1}
            className="min-w-0 flex-1"
          >
            {title}
          </Text>
          {trailing}
        </View>
      ) : null}
      {/* The page (or sheet) already holds the 16 margin that ListSection adds. */}
      <ListSection
        header={headerWithTrailing ? undefined : title}
        footer={typeof footer === 'string' ? footer : undefined}
        first={first || headerWithTrailing}
        className={headerWithTrailing ? '-mx-4 -mt-4' : '-mx-4'}
      >
        {rows}
      </ListSection>
      {typeof footer === 'string' ? null : footer}
    </View>
  )
}

// Rows that aren't a Paper ListRow (older rows, components wrapping rows) don't read ListSection's
// separator flag, so their hairline is drawn here and any ListRow inside them draws none.
function LegacyRowHairline({ inset, children }: { inset: number; children: ReactNode }) {
  const separator = use(ListRowSeparatorContext)
  return (
    <View>
      <ListRowSeparatorContext value={false}>{children}</ListRowSeparatorContext>
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 bg-separator"
          style={{ left: inset, height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </View>
  )
}

/** Muted footnote lined up with section headers; `alert` announces it, `error` also turns it red. */
export function SettingsNote({
  children,
  alert = false,
  error = false
}: {
  children: ReactNode
  alert?: boolean
  error?: boolean
}) {
  return (
    <Text
      variant="footnote"
      tone={error ? 'danger' : 'muted'}
      accessibilityRole={alert || error ? 'alert' : undefined}
      // Android announces newly shown text only through a live region.
      accessibilityLiveRegion={alert || error ? 'polite' : undefined}
      className="px-4 pt-2"
    >
      {children}
    </Text>
  )
}

/** The only line in a group that has nothing to list yet, e.g. no paired desktops. */
export function SettingsEmptyRow({ children }: { children: ReactNode }) {
  return (
    <Text variant="body" tone="muted" className="px-4 py-[11px]">
      {children}
    </Text>
  )
}

// Kept for McpPageFrame and TextInputModal until their screens move to the Paper frame.
export const settingsScreenStylesSheet = themedStyleSheet((colors) => ({
  container: { flex: 1, backgroundColor: colors.groupedPage },
  scrollContent: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  fill: { flexGrow: 1 },
  note: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.textSecondary,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  }
}))
