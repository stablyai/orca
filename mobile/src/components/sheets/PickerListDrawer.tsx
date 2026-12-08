import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { FlatList, StyleSheet } from 'react-native'
import { Plus } from 'lucide-react-native'

import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { BOTTOM_DRAWER_HIDE_DURATION_MS } from '../bottom-drawer/bottom-drawer-constants'
import { SheetHeader } from '../nav-bar/SheetHeader'
import {
  SheetActionRow,
  SheetGroupBand,
  SheetOptionRow,
  SheetRowSeparator,
  SheetRows
} from './sheet-rows'

type PickerListItem = { id: string; label: string; detail?: string }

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
}

export function PickerListDrawer<T extends PickerListItem>({
  visible,
  title,
  items,
  selectedId,
  onSelect,
  onClose,
  renderIcon,
  action
}: Props<T>) {
  const colorScheme = useMobileColorScheme()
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
      {/* Paper's picker sheet: ✕ leading, closes on pick. */}
      <SheetHeader title={title} onClose={finishClose} />
      <SheetRows className="min-h-0 shrink pt-2">
        <FlatList
          data={items}
          extraData={colorScheme}
          keyExtractor={(item) => item.id}
          style={styles.list}
          contentContainerStyle={items.length === 0 ? styles.emptyContent : undefined}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          ItemSeparatorComponent={renderIcon ? PickerIconSeparator : PickerSeparator}
          renderItem={({ item }) => (
            <SheetOptionRow
              label={item.label}
              subtitle={item.detail || undefined}
              leading={renderIcon ? (renderIcon(item) ?? null) : undefined}
              selected={item.id === selectedId}
              accessibilityRole="button"
              onPress={() => closeThenSelect(item)}
            />
          )}
        />
        {action ? (
          <>
            <SheetGroupBand />
            <SheetActionRow
              label={action.label}
              icon={Plus}
              accent
              onPress={() => closeThenAct(action.onPress)}
            />
          </>
        ) : null}
      </SheetRows>
    </BottomDrawer>
  )
}

function PickerSeparator() {
  return <SheetRowSeparator />
}

function PickerIconSeparator() {
  return <SheetRowSeparator leadingIcon />
}

const styles = StyleSheet.create({
  list: { maxHeight: 460, flexGrow: 0 },
  emptyContent: { minHeight: 24 }
})
