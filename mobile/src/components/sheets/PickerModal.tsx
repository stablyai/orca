import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, Text, View, type HostInstance, type ViewStyle } from 'react-native'
import { layout, pressedStyle, radii, spacing, typography, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { RevealInDrawerContext } from '../bottom-drawer/bottom-drawer-modal-host-scope'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow,
  SectionHeader
} from '../list/ListGroup'
import { MobileSearchField } from '../controls/MobileSearchField'
import { SheetHeader } from '../nav-bar/SheetHeader'
import { SheetBarGround } from '../nav-bar/SheetBarGround'
import { filterPickerOptions } from './picker-option-search'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { MobileNoMatchState } from '../feedback/MobileStateView'
import { WaitSpinner } from '../feedback/WaitSpinner'

export type PickerOption<T extends string = string> = {
  value: T
  label: string
  subtitle?: string
  /** What a screen reader says, where an icon tells the row from another. */
  spokenLabel?: string
  disabled?: boolean
  renderIcon?: (selected: boolean) => ReactNode
  /** Draws the label in the face it stands for. */
  fontFamily?: string
  /** Options sharing a section are grouped under its header, in the order they appear. */
  section?: string
  /** Picking it leaves the sheet open. */
  staysOpen?: boolean
}

type PickerSection<T extends string> = {
  key?: string
  title?: string
  options: PickerOption<T>[]
  note?: string | null
}

/** Rows somebody else searches, which may still be arriving. */
type LivePicker<T extends string = string> = {
  sections: PickerSection<T>[]
  query: string
  onQueryChange: (query: string) => void
  /** Moves the cursor to the search once it turns true. */
  focusSearch?: boolean
}

type Props<T extends string = string> = {
  visible: boolean
  title: string
  subtitle?: string
  options: PickerOption<T>[]
  selected: T
  onSelect: (value: T) => void
  onLongSelect?: (value: T) => void
  onClose: () => void
  onAfterClose?: () => void
  zIndex?: number
  searchable?: boolean
  /** What the search is for, e.g. "Search branches". */
  searchPlaceholder?: string
  /** Rewrites the typed text before it is matched, for names that cannot hold every character. */
  toSearchQuery?: (typed: string) => string
  /** True while options load; an empty list would otherwise look like a blank sheet. */
  loading?: boolean
  /** Set when loading failed; shown with Retry when `onRetry` is given. */
  error?: string | null
  onRetry?: () => void
}

type PickerModalContentProps<T extends string = string> = { live?: LivePicker<T> } & Pick<
  Props<T>,
  | 'title'
  | 'subtitle'
  | 'options'
  | 'selected'
  | 'onSelect'
  | 'onLongSelect'
  | 'onClose'
  | 'searchable'
  | 'searchPlaceholder'
  | 'toSearchQuery'
  | 'loading'
  | 'error'
  | 'onRetry'
>

export function PickerModal<T extends string = string>({
  visible,
  title,
  subtitle,
  options,
  selected,
  onSelect,
  onLongSelect,
  onClose,
  onAfterClose,
  zIndex,
  searchable,
  searchPlaceholder,
  toSearchQuery,
  loading,
  error,
  onRetry
}: Props<T>) {
  return (
    <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose} zIndex={zIndex}>
      <PickerModalContent
        title={title}
        subtitle={subtitle}
        options={options}
        selected={selected}
        onSelect={onSelect}
        onLongSelect={onLongSelect}
        onClose={onClose}
        searchable={searchable}
        searchPlaceholder={searchPlaceholder}
        toSearchQuery={toSearchQuery}
        loading={loading}
        error={error}
        onRetry={onRetry}
      />
    </BottomDrawer>
  )
}

export function PickerModalContent<T extends string = string>({
  title,
  subtitle,
  options,
  selected,
  onSelect,
  onLongSelect,
  onClose,
  searchable,
  searchPlaceholder,
  toSearchQuery,
  loading,
  error,
  onRetry,
  live
}: PickerModalContentProps<T>) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [typed, setTyped] = useState('')
  const query = live?.query ?? typed
  // Opens with the chosen row in view, unless that would scroll the search away.
  const reveal = useContext(RevealInDrawerContext)
  const chosenRow = useRef<HostInstance>(null)
  const header = useRef<HostInstance>(null)
  const revealed = useRef(!!searchable && !HEADER_STAYS)
  useEffect(() => {
    if (chosenRow.current && !revealed.current) {
      revealed.current = true
      reveal(chosenRow.current, HEADER_STAYS ? header.current : null)
    }
  })
  const visibleOptions = live
    ? live.sections.flatMap((section) => section.options)
    : searchable
      ? filterPickerOptions(options, toSearchQuery?.(query) ?? query)
      : options
  // Put option rows in shown child; closed BottomDrawer returns null, avoiding hidden-content rebuilds on parent renders.
  const hasIcons = visibleOptions.some((opt) => opt.renderIcon !== undefined)
  // Without the copy, the page's React Compiler reuses the same array across searches.
  const sections: PickerSection<T>[] = live ? [...live.sections] : []
  for (const opt of live ? [] : visibleOptions) {
    const last = sections.at(-1)
    if (last && last.title === opt.section) {
      last.options.push(opt)
    } else {
      sections.push({ title: opt.section, options: [opt] })
    }
  }
  const failure =
    // A transport drop can carry an empty message; it is still a failure, so test for null.
    !loading && error != null ? (
      <View style={styles.errorBlock}>
        <Text style={styles.errorText}>{error}</Text>
        {onRetry ? (
          <Pressable
            style={({ pressed }) => [styles.retryButton, pressed && pressedStyle]}
            accessibilityRole="button"
            onPress={onRetry}
          >
            <Text style={styles.retryText}>{t('common.retry', 'Retry')}</Text>
          </Pressable>
        ) : null}
      </View>
    ) : null
  return (
    <View style={styles.content}>
      <View ref={header} style={styles.header}>
        <SheetBarGround />
        <SheetHeader title={title} subtitle={subtitle || undefined} />
        {searchable ? (
          <MobileSearchField
            value={query}
            onChangeText={(text) => {
              ;(live?.onQueryChange ?? setTyped)(text)
              reveal(null)
            }}
            placeholder={
              searchPlaceholder ?? t('automations.mobile.searchOptions', 'Search options')
            }
            autoFocus={live?.focusSearch}
          />
        ) : null}
      </View>
      {loading ? <WaitSpinner style={styles.status} /> : null}
      {live ? null : failure}
      {!live && !loading && !failure && options.length > 0 && visibleOptions.length === 0 ? (
        <MobileNoMatchState onClear={() => setTyped('')} />
      ) : null}
      {sections.map((section, index) => (
        <View key={section.key ?? section.options[0]?.value}>
          {section.title !== undefined && section.options.length > 0 ? (
            <SectionHeader title={section.title} first={index === 0} />
          ) : null}
          <ListGroup separatorInset={hasIcons ? LIST_LEADING_INSET : LIST_ROW_PADDING}>
            {section.options.map((opt) => {
              const isSelected = opt.value === selected
              return (
                <View key={opt.value} ref={isSelected ? chosenRow : undefined} collapsable={false}>
                  <ListRow
                    title={opt.label}
                    // Names from elsewhere may differ only at their end.
                    wrapTitle={live !== undefined}
                    titleLines={2}
                    titleContent={
                      opt.fontFamily === undefined ? undefined : (
                        <Text style={{ fontFamily: opt.fontFamily }}>{opt.label}</Text>
                      )
                    }
                    subtitle={opt.subtitle}
                    accessibilityLabel={opt.spokenLabel}
                    leading={opt.renderIcon?.(isSelected)}
                    selected={isSelected}
                    disabled={opt.disabled}
                    accessibilityRole="button"
                    onPress={() => {
                      onSelect(opt.value)
                      if (!opt.staysOpen) {
                        onClose()
                      }
                    }}
                    onLongPress={
                      onLongSelect
                        ? () => {
                            onLongSelect(opt.value)
                            onClose()
                          }
                        : undefined
                    }
                  />
                </View>
              )
            })}
          </ListGroup>
          {section.note ? <SettingsNote>{section.note}</SettingsNote> : null}
        </View>
      ))}
      {/* Under rows that may be in use: above them it would push them from under a finger. */}
      {live ? failure : null}
    </View>
  )
}

// React Native itself has no sticky position.
const HEADER_STAYS = Platform.OS === 'web'

const stylesSheet = themedStyleSheet((colors) => ({
  // A long list opens part way down, so its title and search stay over it.
  header: HEADER_STAYS
    ? {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RN Web renders CSS sticky; this branch never reaches native.
        position: 'sticky' as ViewStyle['position'],
        top: 0,
        zIndex: 1,
        // To the sheet's edges, so what passes under it is not cut off in a box.
        marginHorizontal: -layout.groupInset,
        paddingHorizontal: layout.groupInset,
        // The gap below, as its own: rows pass under it instead of touching the search.
        paddingBottom: spacing.sm,
        marginBottom: -spacing.sm
      }
    : {},
  content: {
    gap: spacing.sm
  },
  status: { paddingVertical: spacing.lg },
  errorBlock: { alignItems: 'flex-start', paddingHorizontal: spacing.lg },
  errorText: { color: colors.textMuted, fontSize: typography.metaSize },
  retryButton: {
    marginTop: spacing.md,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill
  },
  retryText: { ...type.button, color: colors.textPrimary }
}))
