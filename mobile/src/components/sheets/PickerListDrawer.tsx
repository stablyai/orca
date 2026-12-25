import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react'
import { FlatList, StyleSheet, Text, View } from 'react-native'
import { Plus } from 'lucide-react-native'

import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { BOTTOM_DRAWER_HIDE_DURATION_MS } from '../bottom-drawer/bottom-drawer-constants'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListGroup, ListRow } from '../list/ListGroup'
import { SheetHeader } from '../nav-bar/SheetHeader'

type PickerListItem = { id: string; label: string; detail?: string }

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
  renderDetail,
  footnote,
  accessibilityLabelFor
}: Props<T>) {
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const colors = useMobileColors()
  const [closing, setClosing] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const drawerVisible = visible && !closing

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
      <FlatList
        data={items}
        extraData={colorScheme}
        keyExtractor={(item) => item.id}
        style={styles.group}
        contentContainerStyle={items.length === 0 ? styles.emptyContent : undefined}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        ItemSeparatorComponent={renderIcon ? PickerIconSeparator : PickerSeparator}
        renderItem={({ item }) => (
          <ListRow
            title={item.label}
            subtitle={item.detail || undefined}
            detail={renderDetail?.(item)}
            accessibilityLabel={accessibilityLabelFor?.(item)}
            leading={renderIcon ? (renderIcon(item) ?? null) : undefined}
            selected={item.id === selectedId}
            onPress={() => closeThenSelect(item)}
          />
        )}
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

function PickerSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

function PickerIconSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={[styles.separator, styles.separatorIcon]} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    marginTop: -spacing.xs
  },
  group: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    overflow: 'hidden',
    maxHeight: 460,
    flexGrow: 0
  },
  action: {
    marginTop: spacing.md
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
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginLeft: LIST_ROW_PADDING
  },
  separatorIcon: {
    marginLeft: LIST_LEADING_INSET
  }
}))
