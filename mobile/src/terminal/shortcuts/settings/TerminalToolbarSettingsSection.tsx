import { useMemo, useState } from 'react'
import { useWindowDimensions } from 'react-native'
import { CircleMinus } from 'lucide-react-native'
import { SwipeRowActions } from '../../../components/list/SwipeRowActions'
import { DragReorderList } from '../../../components/reorder/DragReorderList'
import { SettingsSection } from '../../../settings/settings-screen-frame'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { ListRow } from '../../../ui/components/ListRow'
import { KeyPickerSheet, type KeyPickerOption } from './KeyPickerSheet'
import type { CustomKey } from '../../key-input/terminal-custom-keys'
import type { TerminalAccessoryLayout } from '../../key-input/terminal-accessory-layout'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import {
  TERMINAL_TOOLBAR_ACTION_IDS,
  TERMINAL_TOOLBAR_MODIFIER_IDS,
  customToolbarItemId,
  DEFAULT_TERMINAL_TOOLBAR_ITEM_IDS,
  normalizeTerminalToolbarItemIds,
  resolveTerminalToolbarItems,
  terminalToolbarItem,
  type TerminalToolbarItem
} from '../../key-input/terminal-toolbar-items'
import { terminalToolbarItemName } from './terminal-toolbar-item-names'
import { withVisibleOrder } from './terminal-key-row-entries'
import { CustomKeyModal } from './CustomKeyModal'
import { getResponsiveLayoutMetrics } from '../../../layout/responsive-layout-metrics'
import type { TerminalKeySettingsProps } from './terminal-key-settings-props'

// Paper's one-line row: 12 + 22 + 12.
const TOOLBAR_ROW_HEIGHT = 46
const NEW_TOOLBAR_KEY = '\u0000new'

type PickerOption = KeyPickerOption

type ToolbarChange = (ids: string[]) => string[]

type Props = TerminalKeySettingsProps & {
  toolbarItemIds: string[] | undefined
  customKeys: CustomKey[]
  updateLayout: (change: (current: TerminalAccessoryLayout) => TerminalAccessoryLayout) => void
  adoptStoredCustomKeys: (keys: CustomKey[]) => void
}

/** Only phones have the toolbar; tablets keep the scrolling key row. */
export function useTerminalToolbarShown(): boolean {
  const { width, height } = useWindowDimensions()
  return !getResponsiveLayoutMetrics(width, height).isTabletLayout
}

/** The phone toolbar's items in order, on phones only. */
export function TerminalToolbarSettingsSection(props: Props): React.JSX.Element | null {
  return useTerminalToolbarShown() ? <ToolbarSection {...props} /> : null
}

/** Swipe an item away, drag to reorder, add from the rest. */
function ToolbarSection({
  editing,
  toolbarItemIds,
  customKeys,
  scrollRef,
  scrollOffsetY,
  scrollContentHeight,
  onDragActiveChange,
  updateLayout,
  adoptStoredCustomKeys
}: Props): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const customById = useMemo(() => new Map(customKeys.map((key) => [key.id, key])), [customKeys])
  const items = useMemo(
    () => resolveTerminalToolbarItems(toolbarItemIds, new Set(customById.keys())),
    [toolbarItemIds, customById]
  )
  const [keySheetOpen, setKeySheetOpen] = useState(false)
  const { edit: onEdit, keysChanged } = useTerminalToolbarEdits({
    updateLayout,
    customKeys,
    adoptStoredCustomKeys
  })
  const [pickerOpen, setPickerOpen] = useState(false)
  // A new key's sheet waits for the picker to finish closing: iOS presents one sheet at a time.
  const [newKeyAfterPicker, setNewKeyAfterPicker] = useState(false)
  const add = (value: string) => {
    setPickerOpen(false)
    if (value === NEW_TOOLBAR_KEY) {
      setNewKeyAfterPicker(true)
    } else {
      onEdit((ids) => (ids.includes(value) ? ids : [...ids, value]))
    }
  }
  const name = (item: TerminalToolbarItem) => terminalToolbarItemName(item, t, customById)

  return (
    <SettingsSection
      first
      title={t('components.terminalToolbarSettings.toolbar', 'Toolbar')}
      footer={
        editing
          ? t(
              'components.terminalToolbarSettings.footerEditing',
              'Mic and keyboard stay at the end.'
            )
          : t(
              'components.terminalToolbarSettings.footer',
              'Swipe an item left to remove it. Mic and keyboard stay at the end.'
            )
      }
    >
      {editing ? (
        <DragReorderList
          key="toolbar"
          items={items}
          itemKey={(item) => item.id}
          rowHeight={TOOLBAR_ROW_HEIGHT}
          scrollRef={scrollRef}
          scrollOffsetY={scrollOffsetY}
          scrollContentHeight={scrollContentHeight}
          onDragActiveChange={onDragActiveChange}
          // Ids saved but not shown (a deleted custom key) are dropped with the new order.
          onReorder={(ordered) =>
            onEdit((ids) => withVisibleOrder(ids, new Set(items.map((item) => item.id)), ordered))
          }
          renderRow={(item) => {
            const { title, detail } = name(item)
            return (
              // Lines up with ListRow's text (16 in, 12 to its trailing value).
              <View className="h-full flex-1 flex-row items-center gap-3 pl-4">
                <Text numberOfLines={1} className="min-w-0 flex-1">
                  {title}
                </Text>
                {detail ? <Text tone="muted">{detail}</Text> : null}
              </View>
            )
          }}
        />
      ) : (
        items.map((item) => {
          const { title, detail } = name(item)
          return (
            <SwipeRowActions
              key={item.id}
              trailing={{
                label: t('components.terminalShortcutSettings.remove', 'Remove'),
                accessibilityLabel: t(
                  'components.terminalShortcutSettings.removeShortcut',
                  'Remove {{label}}',
                  { label: title }
                ),
                icon: CircleMinus,
                background: colors.mutedForeground,
                foreground: colors.brandForeground,
                onPress: () => onEdit((ids) => ids.filter((id) => id !== item.id))
              }}
            >
              {() => <ListRow title={title} value={detail} />}
            </SwipeRowActions>
          )
        })
      )}
      {editing ? null : (
        <ListRow
          key="addToToolbar"
          title={t('components.terminalToolbarSettings.addToToolbar', 'Add to toolbar')}
          tone="action"
          onPress={() => setPickerOpen(true)}
        />
      )}
      <KeyPickerSheet
        visible={pickerOpen}
        title={t('components.terminalToolbarSettings.addToToolbar', 'Add to toolbar')}
        options={toolbarAddOptions(toolbarItemIds, customKeys, t)}
        onPick={add}
        onClose={() => setPickerOpen(false)}
        onAfterClose={() => {
          if (newKeyAfterPicker) {
            setNewKeyAfterPicker(false)
            setKeySheetOpen(true)
          }
        }}
      />
      {/* Its own key sheet: a key made from here goes on the toolbar too. */}
      <CustomKeyModal
        visible={keySheetOpen}
        onClose={() => setKeySheetOpen(false)}
        onKeysChanged={keysChanged}
      />
    </SettingsSection>
  )
}

/**
 * Toolbar writes through the page's layout update; a first edit saves the default. Edits work on
 * the saved ids, so a custom key whose store hasn't loaded yet keeps its place instead of being
 * dropped; the toolbar only shows keys that exist.
 */
function useTerminalToolbarEdits({
  updateLayout,
  customKeys,
  adoptStoredCustomKeys
}: Pick<Props, 'updateLayout' | 'customKeys' | 'adoptStoredCustomKeys'>) {
  const edit = (change: ToolbarChange) =>
    updateLayout((current) => ({
      ...current,
      toolbarItemIds: change(
        normalizeTerminalToolbarItemIds(current.toolbarItemIds) ?? [
          ...DEFAULT_TERMINAL_TOOLBAR_ITEM_IDS
        ]
      )
    }))
  return {
    edit,
    /** The stored keys after this section's key sheet saves: the new one joins the toolbar. */
    keysChanged: (keys: CustomKey[]) => {
      const known = new Set(customKeys.map((key) => key.id))
      const added = keys
        .filter((key) => !known.has(key.id))
        .map((key) => customToolbarItemId(key.id))
      if (added.length > 0) {
        edit((ids) => [...ids, ...added.filter((id) => !ids.includes(id))])
      }
      adoptStoredCustomKeys(keys)
    }
  }
}

/** Everything not on the toolbar yet, then a new key. */
function toolbarAddOptions(
  toolbarItemIds: string[] | undefined,
  customKeys: CustomKey[],
  t: Translate
): PickerOption[] {
  const customById = new Map(customKeys.map((key) => [key.id, key]))
  const shown = new Set(
    resolveTerminalToolbarItems(toolbarItemIds, new Set(customById.keys())).map((item) => item.id)
  )
  const ids = [
    ...TERMINAL_TOOLBAR_ACTION_IDS,
    ...TERMINAL_TOOLBAR_MODIFIER_IDS,
    ...TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => key.id),
    ...customKeys.map((key) => customToolbarItemId(key.id))
  ]
  const options = ids.flatMap((id): PickerOption[] => {
    const item = terminalToolbarItem(id)
    if (!item || shown.has(id)) {
      return []
    }
    const { title, detail } = terminalToolbarItemName(item, t, customById)
    return [{ value: id, label: title, subtitle: detail }]
  })
  return [
    ...options,
    { value: NEW_TOOLBAR_KEY, label: t('components.terminalShortcutSettings.newKey', 'New key…') }
  ]
}
