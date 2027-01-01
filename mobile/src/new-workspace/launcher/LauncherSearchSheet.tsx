import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import { FlatList, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SheetTopFade } from '../../components/bottom-drawer/sheet-top-fade'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { ListRow, SectionHeader } from '../../components/list/ListGroup'
import {
  NavBarButton,
  NavBarButtonGroup,
  NavBarButtonOnSheetContext
} from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { launcherStylesSheet } from './launcher-styles'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

export type LauncherSheetRow = {
  kind: 'row'
  key: string
  title: string
  /** Wraps a long title instead of cutting it, e.g. a model's provider-qualified name. */
  wrapTitle?: boolean
  subtitle?: string
  value?: string
  icon: ReactNode
  selected?: boolean
  accent?: boolean
  onPress?: () => void
}

/** Rows that follow each other draw as one group; a header or a node ends it. */
export type LauncherSheetItem =
  | LauncherSheetRow
  | { kind: 'header'; key: string; title: string }
  | { kind: 'node'; key: string; node: ReactElement }

type SearchSheetProps = {
  placeholder: string
  onClose: () => void
  /** Something was typed. */
  onSearch?: () => void
  /** `query` is trimmed. Return picks the first row while something is typed. */
  children: (query: string) => readonly LauncherSheetItem[]
}

/** What the launcher's long lists share: search is ready on open, and Return picks the first match. */
export function LauncherSearchSheet({
  visible,
  ...props
}: SearchSheetProps & { visible: boolean }) {
  // Each open starts with an empty search, even one that catches the sheet still closing.
  const [open, setOpen] = useState({ visible, count: 0 })
  if (open.visible !== visible) {
    setOpen({ visible, count: open.count + (visible ? 1 : 0) })
  }
  return (
    <BottomDrawer
      visible={visible}
      onClose={props.onClose}
      dragContentToDismiss={false}
      contentScrollable={false}
      fillAvailable
      zIndex={1100}
    >
      <SearchSheetBody key={open.count} {...props} />
    </BottomDrawer>
  )
}

function SearchSheetBody({ placeholder, onClose, onSearch, children }: SearchSheetProps) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(launcherStylesSheet)
  const [query, setQuery] = useState('')
  const list = useRef<FlatList<LauncherSheetItem>>(null)
  const trimmed = query.trim()
  const items = children(trimmed)
  const first = items.find((item) => item.kind === 'row')
  return (
    <View style={styles.searchRoot}>
      <View style={styles.searchHeader}>
        <MobileSearchField
          value={query}
          onChangeText={(text) => {
            setQuery(text)
            if (text.trim()) {
              onSearch?.()
            }
          }}
          placeholder={placeholder}
          accessibilityLabel={placeholder}
          autoFocus
          returnKeyType="go"
          onSubmitEditing={() => {
            if (trimmed) {
              first?.onPress?.()
            }
          }}
          style={styles.searchField}
        />
        <NavBarButtonOnSheetContext value>
          <NavBarButtonGroup>
            <NavBarButton
              icon={X}
              accessibilityLabel={t('common.close', 'Close')}
              onPress={onClose}
            />
          </NavBarButtonGroup>
        </NavBarButtonOnSheetContext>
      </View>
      <View style={styles.results}>
        <SheetTopFade list={list} />
        <FlatList
          ref={list}
          data={items}
          keyExtractor={(item) => item.key}
          style={styles.results}
          contentContainerStyle={styles.resultsContent}
          initialNumToRender={16}
          keyboardShouldPersistTaps="handled"
          {...dragDismissesKeyboard()}
          showsVerticalScrollIndicator={false}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {t('newWorkspace.launcher.noMatches', 'No matches for “{{query}}”', {
                query: trimmed
              })}
            </Text>
          }
          renderItem={({ item, index }) =>
            item.kind === 'header' ? (
              <SectionHeader title={item.title} first={index === 0} />
            ) : item.kind === 'node' ? (
              item.node
            ) : (
              <SheetRow
                row={item}
                first={items[index - 1]?.kind !== 'row'}
                last={items[index + 1]?.kind !== 'row'}
              />
            )
          }
        />
        <SearchScroll query={query} list={list} />
      </View>
    </View>
  )
}

function SheetRow({ row, first, last }: { row: LauncherSheetRow; first: boolean; last: boolean }) {
  const styles = useThemedStyles(launcherStylesSheet)
  return (
    <View style={[styles.sheetRow, first && styles.sheetRowFirst, last && styles.sheetRowLast]}>
      {first ? null : <View style={styles.sheetRowSeparator} />}
      <ListRow
        title={row.title}
        wrapTitle={row.wrapTitle}
        subtitle={row.subtitle}
        subtitleLines={1}
        value={row.value}
        leading={row.icon}
        selected={row.selected}
        accent={row.accent}
        onPress={row.onPress}
        accessibilityLabel={[row.title, row.subtitle, row.value].filter(Boolean).join(', ')}
      />
    </View>
  )
}
