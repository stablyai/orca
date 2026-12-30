import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useState, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { pressedStyle, radii, spacing, typography } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow,
  SectionHeader
} from '../list/ListGroup'
import { MobileSearchField } from '../controls/MobileSearchField'
import { SheetHeader } from '../nav-bar/SheetHeader'
import { filterPickerOptions } from './picker-option-search'

export type PickerOption<T extends string = string> = {
  value: T
  label: string
  subtitle?: string
  disabled?: boolean
  renderIcon?: (selected: boolean) => ReactNode
  /** Draws the label in the face it stands for. */
  fontFamily?: string
  /** Options sharing a section are grouped under its header, in the order they appear. */
  section?: string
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

type PickerModalContentProps<T extends string = string> = Pick<
  Props<T>,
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
      <SheetHeader title={title} subtitle={subtitle || undefined} />

      <PickerModalContent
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

function PickerModalContent<T extends string = string>({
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
  onRetry
}: PickerModalContentProps<T>) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [query, setQuery] = useState('')
  const visibleOptions = searchable
    ? filterPickerOptions(options, toSearchQuery?.(query) ?? query)
    : options
  // Put option rows in shown child; closed BottomDrawer returns null, avoiding hidden-content rebuilds on parent renders.
  const hasIcons = visibleOptions.some((opt) => opt.renderIcon !== undefined)
  const sections: { title: string | undefined; options: PickerOption<T>[] }[] = []
  for (const opt of visibleOptions) {
    const last = sections.at(-1)
    if (last && last.title === opt.section) {
      last.options.push(opt)
    } else {
      sections.push({ title: opt.section, options: [opt] })
    }
  }
  return (
    <View style={styles.content}>
      {searchable ? (
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={searchPlaceholder ?? t('automations.mobile.searchOptions', 'Search options')}
        />
      ) : null}
      {loading ? (
        <ActivityIndicator style={styles.status} size="small" color={colors.textSecondary} />
      ) : null}
      {/* A transport drop can carry an empty message; it is still a failure, so test for null. */}
      {!loading && error != null ? (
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
      ) : null}
      {sections.map((section, index) => (
        <View key={section.options[0]?.value}>
          {section.title !== undefined ? (
            <SectionHeader title={section.title} first={index === 0} />
          ) : null}
          <ListGroup separatorInset={hasIcons ? LIST_LEADING_INSET : LIST_ROW_PADDING}>
            {section.options.map((opt) => {
              const isSelected = opt.value === selected
              return (
                <ListRow
                  key={opt.value}
                  title={opt.label}
                  titleContent={
                    opt.fontFamily === undefined ? undefined : (
                      <Text style={{ fontFamily: opt.fontFamily }}>{opt.label}</Text>
                    )
                  }
                  subtitle={opt.subtitle}
                  leading={opt.renderIcon?.(isSelected)}
                  selected={isSelected}
                  disabled={opt.disabled}
                  accessibilityRole="button"
                  onPress={() => {
                    onSelect(opt.value)
                    onClose()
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
              )
            })}
          </ListGroup>
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: {
    gap: spacing.sm
  },
  status: { paddingVertical: spacing.lg },
  errorBlock: { alignItems: 'flex-start', paddingHorizontal: spacing.lg },
  errorText: { color: colors.textMuted, fontSize: typography.metaSize },
  retryButton: {
    marginTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised
  },
  retryText: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' }
}))
