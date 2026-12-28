import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react'
import { FlatList, StyleSheet, Text, View } from 'react-native'
import { Plus } from 'lucide-react-native'

import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { BOTTOM_DRAWER_HIDE_DURATION_MS } from '../bottom-drawer/bottom-drawer-constants'
import { MobileSearchField } from '../controls/MobileSearchField'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListGroup, ListRow } from '../list/ListGroup'
import { SheetHeader } from '../nav-bar/SheetHeader'
import {
  PICKER_SEARCH_MIN_ITEMS,
  filterPickerItems,
  type PickerListItem
} from './picker-list-search'

// Shows ~5 rows above the fold while keeping the search field anchored above the keyboard.
const COMPACT_SEARCH_LIST_HEIGHT = 336

type Props<T extends PickerListItem> = {
  visible: boolean
  title: string
  subtitle?: string
  trailing?: ComponentProps<typeof SheetHeader>['trailing']
  items: T[]
  selectedId: string
  onSelect: (item: T) => void
  onClose: () => void
  renderIcon?: (item: T) => ReactNode
  /** One accent row in its own group under the list, such as "Add project…"; it stays in view however long the list. */
  action?: { label: string; onPress: () => void }
  /** Shows a search field and compact scrollable viewport once the list reaches PICKER_SEARCH_MIN_ITEMS. */
  searchPlaceholder?: string
  /** Richer content under a row's label, such as an account's usage. */
  renderDetail?: (item: T) => ReactNode
  /** A muted line under the list that says what a pick changes. */
  footnote?: string
  /** What a screen reader says for a row when its label alone can't tell it from another. */
  accessibilityLabelFor?: (item: T) => string
}

export function PickerListDrawer<T extends PickerListItem>({
  visible,
  title,
  subtitle,
  trailing,
  items,
  selectedId,
  onSelect,
  onClose,
  renderIcon,
  action,
  searchPlaceholder,
  renderDetail,
  footnote,
  accessibilityLabelFor
}: Props<T>) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const colors = useMobileColors()
  const [closing, setClosing] = useState(false)
  const [query, setQuery] = useState('')
  const listRef = useRef<FlatList<T>>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drawerVisible = visible && !closing
  const wantsSearch = searchPlaceholder !== undefined && items.length >= PICKER_SEARCH_MIN_ITEMS
  // Upgrade to searchable if late-arriving items cross the threshold while open, but never drop an open search input.
  const [searchable, setSearchable] = useState(wantsSearch)
  const [wasVisible, setWasVisible] = useState(visible)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    if (visible) {
      setSearchable(wantsSearch)
      setQuery('')
    }
  } else if (visible && !searchable && wantsSearch) {
    setSearchable(true)
  }

  const hasQuery = searchable && query.trim().length > 0
  const shownItems = useMemo(
    () => (hasQuery ? filterPickerItems(items, query) : items),
    [hasQuery, items, query]
  )

  useEffect(() => {
    if (visible) {
      setClosing(false)
    }
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
    }
  }, [visible])

  const finishClose = useCallback(() => {
    setClosing(false)
    onClose()
  }, [onClose])

  const closeThenSelect = useCallback(
    (item: T) => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
      setClosing(true)
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null
        onClose()
        onSelect(item)
      }, BOTTOM_DRAWER_HIDE_DURATION_MS)
    },
    [onClose, onSelect]
  )

  const closeThenAct = useCallback((act: () => void) => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
    }
    setClosing(true)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      act()
    }, BOTTOM_DRAWER_HIDE_DURATION_MS)
  }, [])

  return (
    <BottomDrawer
      visible={drawerVisible}
      onClose={finishClose}
      dragContentToDismiss={false}
      contentScrollable={false}
    >
      <View style={styles.header}>
        <SheetHeader title={title} subtitle={subtitle} trailing={trailing} />
      </View>
      {searchable && searchPlaceholder !== undefined ? (
        <View style={styles.search}>
          <MobileSearchField
            value={query}
            onChangeText={(next) => {
              setQuery(next)
              // The best matches come first; an old scroll offset would hide them.
              listRef.current?.scrollToOffset({ offset: 0, animated: false })
            }}
            placeholder={searchPlaceholder}
          />
        </View>
      ) : null}
      <FlatList
        ref={listRef}
        data={shownItems}
        extraData={colorScheme}
        keyExtractor={(item) => item.id}
        style={searchable ? styles.listCompactSearch : styles.listDefault}
        contentContainerStyle={shownItems.length === 0 ? styles.emptyContent : undefined}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={searchable ? 'on-drag' : undefined}
        nestedScrollEnabled
        ListEmptyComponent={
          hasQuery ? (
            <View style={styles.emptyCard}>
              <Text style={styles.noMatches} accessibilityLiveRegion="polite">
                {t('components.pickerListDrawer.noMatches', 'No matches')}
              </Text>
            </View>
          ) : undefined
        }
        renderItem={({ item, index }) => {
          const isFirst = index === 0
          const isLast = index === shownItems.length - 1
          return (
            <View style={[styles.rowCard, isFirst && styles.rowFirst, isLast && styles.rowLast]}>
              {!isFirst ? (
                <View style={[styles.separator, renderIcon && styles.separatorIcon]} />
              ) : null}
              <ListRow
                title={item.label}
                subtitle={item.detail || undefined}
                detail={renderDetail?.(item)}
                accessibilityLabel={accessibilityLabelFor?.(item)}
                leading={renderIcon ? (renderIcon(item) ?? null) : undefined}
                selected={item.id === selectedId}
                onPress={() => closeThenSelect(item)}
              />
            </View>
          )
        }}
      />
      {action ? (
        <ListGroup style={styles.action} separatorInset={LIST_LEADING_INSET}>
          <ListRow
            key="action"
            title={action.label}
            accent
            leading={<Plus size={18} color={colors.accentBlue} strokeWidth={2.2} />}
            onPress={() => closeThenAct(action.onPress)}
          />
        </ListGroup>
      ) : null}
      {footnote ? <Text style={styles.footnote}>{footnote}</Text> : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    marginTop: -spacing.xs,
    flexShrink: 0
  },
  search: {
    marginBottom: spacing.md,
    flexShrink: 0
  },
  listDefault: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    overflow: 'hidden',
    maxHeight: 460,
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0
  },
  listCompactSearch: {
    borderRadius: radii.surface,
    overflow: 'hidden',
    height: COMPACT_SEARCH_LIST_HEIGHT,
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0
  },
  rowCard: {
    backgroundColor: colors.sheetGroup,
    overflow: 'hidden'
  },
  rowFirst: {
    borderTopLeftRadius: radii.surface,
    borderTopRightRadius: radii.surface
  },
  rowLast: {
    borderBottomLeftRadius: radii.surface,
    borderBottomRightRadius: radii.surface
  },
  action: {
    marginTop: spacing.md,
    flexShrink: 0
  },
  footnote: {
    ...type.footnote,
    color: colors.textMuted,
    textAlign: 'center',
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg
  },
  emptyContent: {
    minHeight: spacing.xl
  },
  emptyCard: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.lg,
    alignItems: 'center'
  },
  noMatches: {
    ...type.rowSubtitle,
    color: colors.textMuted
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: LIST_ROW_PADDING
  },
  separatorIcon: {
    marginLeft: LIST_LEADING_INSET
  }
}))
