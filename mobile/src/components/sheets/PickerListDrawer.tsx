import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FlatList, StyleSheet, View } from 'react-native'
import { Plus } from 'lucide-react-native'

import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { BOTTOM_DRAWER_HIDE_DURATION_MS } from '../bottom-drawer/bottom-drawer-constants'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow,
  SectionHeader
} from '../list/ListGroup'
import { SheetHeader } from '../nav-bar/SheetHeader'
import {
  buildPickerListEntries,
  type PickerListItem,
  type PickerListSection
} from './picker-list-entries'

type Props<T extends PickerListItem> = {
  visible: boolean
  title: string
  items: T[]
  selectedId: string
  onSelect: (item: T) => void
  onClose: () => void
  renderIcon?: (item: T) => ReactNode
  /** One accent row in its own group under the list, such as "Add project…"; it stays in view however long the list. */
  action?: { label: string; onPress: () => void }
  /** Optional grouped sections (e.g. Recent / Projects / Folders); a lone populated section omits its header. */
  sections?: readonly PickerListSection<T>[]
}

export function PickerListDrawer<T extends PickerListItem>({
  visible,
  title,
  items,
  selectedId,
  onSelect,
  onClose,
  renderIcon,
  action,
  sections
}: Props<T>) {
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const colors = useMobileColors()
  const [closing, setClosing] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drawerVisible = visible && !closing
  const entries = useMemo(() => buildPickerListEntries(items, sections), [items, sections])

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
        <SheetHeader title={title} />
      </View>
      <FlatList
        data={entries}
        extraData={colorScheme}
        keyExtractor={(entry) => entry.key}
        style={styles.listDefault}
        contentContainerStyle={entries.length === 0 ? styles.emptyContent : undefined}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        renderItem={({ item: entry }) => {
          if (entry.kind === 'header') {
            return <SectionHeader title={entry.title} first={entry.first} />
          }
          return (
            <View
              style={[
                styles.rowCard,
                entry.isFirst && styles.rowFirst,
                entry.isLast && styles.rowLast
              ]}
            >
              {!entry.isFirst ? (
                <View style={[styles.separator, renderIcon && styles.separatorIcon]} />
              ) : null}
              <ListRow
                title={entry.item.label}
                subtitle={entry.item.detail || undefined}
                leading={renderIcon ? (renderIcon(entry.item) ?? null) : undefined}
                selected={entry.item.id === selectedId}
                onPress={() => closeThenSelect(entry.item)}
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
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    marginTop: -spacing.xs,
    flexShrink: 0
  },
  listDefault: {
    maxHeight: 460,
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
  emptyContent: {
    minHeight: spacing.xl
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
