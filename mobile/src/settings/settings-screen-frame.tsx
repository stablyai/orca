import type { ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  NATIVE_SCREEN_HEADER,
  ScreenHeader,
  type ScreenHeaderProps
} from '../components/nav-bar/ScreenHeader'
import {
  GroupedListScreen,
  ListGroup,
  LIST_ROW_PADDING,
  SectionHeader
} from '../components/list/ListGroup'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

type SettingsHeaderProps = Pick<
  ScreenHeaderProps,
  | 'title'
  | 'onBack'
  | 'actions'
  | 'largeTitle'
  | 'subtitle'
  | 'onTitlePress'
  | 'titleAccessibilityLabel'
>

/** A settings screen's header, for screens that lay out their own body. */
export function SettingsNavBar(props: SettingsHeaderProps) {
  return <ScreenHeader {...props} />
}

/** A settings screen: its header, then scrolling grouped sections. */
export function SettingsScreen({
  title,
  onBack,
  actions,
  largeTitle,
  children,
  overlays,
  fillContent = false
}: SettingsHeaderProps & {
  children: ReactNode
  /** Lets a centred loading or empty state fill the space under the bar. */
  fillContent?: boolean
  /** Sheets and pickers, kept outside the scroll view so their backdrop covers the screen. */
  overlays?: ReactNode
}) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const insets = useSafeAreaInsets()
  return (
    <SafeAreaView
      style={settingsScreenStyles.groupedContainer}
      edges={NATIVE_SCREEN_HEADER ? [] : ['top']}
    >
      <ScreenHeader title={title} onBack={onBack} actions={actions} largeTitle={largeTitle} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[
          settingsScreenStyles.scrollContent,
          fillContent && settingsScreenStyles.fill,
          { paddingBottom: insets.bottom + spacing.xl }
        ]}
        showsVerticalScrollIndicator={false}
      >
        <GroupedListScreen>{children}</GroupedListScreen>
      </ScrollView>
      {overlays}
    </SafeAreaView>
  )
}

/** A labelled group of rows, with an optional note under it. */
export function SettingsSection({
  title,
  footer,
  first = false,
  separatorInset,
  radioGroup = false,
  trailing,
  children
}: {
  title?: string
  /** Beside the title, e.g. a compact action for the whole group. */
  trailing?: ReactNode
  /** Explains the group; a string becomes a note, anything else renders as is. */
  footer?: ReactNode
  /** The first section on the screen sits closer to the bar. */
  first?: boolean
  separatorInset?: number
  /** The rows are one pick-one choice. */
  radioGroup?: boolean
  children: ReactNode
}) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  return (
    <View
      style={!title && !first && settingsScreenStyles.untitledGap}
      accessibilityRole={radioGroup ? 'radiogroup' : undefined}
    >
      {title ? <SectionHeader title={title} first={first} trailing={trailing} /> : null}
      <ListGroup separatorInset={separatorInset}>{children}</ListGroup>
      {typeof footer === 'string' ? <SettingsNote>{footer}</SettingsNote> : footer}
    </View>
  )
}

/** Grey explanatory text lined up with the row text; `alert` announces it, `error` also turns it red. */
export function SettingsNote({
  children,
  alert = false,
  error = false
}: {
  children: ReactNode
  alert?: boolean
  error?: boolean
}) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  return (
    <Text
      accessibilityRole={alert || error ? 'alert' : undefined}
      // Android announces newly shown text only through a live region.
      accessibilityLiveRegion={alert || error ? 'polite' : undefined}
      style={[settingsScreenStyles.note, error && settingsScreenStyles.noteError]}
    >
      {children}
    </Text>
  )
}

/** The only line in a group that has nothing to list yet, e.g. no paired desktops. */
export function SettingsEmptyRow({ children }: { children: ReactNode }) {
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  return <Text style={settingsScreenStyles.emptyRow}>{children}</Text>
}

export const settingsScreenStylesSheet = themedStyleSheet((colors) => ({
  container: { flex: 1, backgroundColor: colors.groupedPage },
  groupedContainer: { flex: 1, backgroundColor: colors.groupedBackground },
  scrollContent: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  fill: { flexGrow: 1 },
  untitledGap: { marginTop: spacing.lg },
  note: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.textSecondary,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  },
  noteError: { color: colors.statusRed },
  emptyRow: {
    fontSize: 15,
    color: colors.textSecondary,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.md
  }
}))
