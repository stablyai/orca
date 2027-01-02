import { useCallback, useEffect, useMemo, useState } from 'react'
import { AppState, Text, View, type AppStateStatus } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { CircleMinus } from 'lucide-react-native'
import { useNavRail } from '../../../layout/nav-rail'
import { useDirectionPadAvailable } from '../../../layout/use-shell-side-rail'
import { CustomKeyModal } from './CustomKeyModal'
import { ListRow } from '../../../components/list/ListGroup'
import { SwipeRowActions } from '../../../components/list/SwipeRowActions'
import { Presence } from '../../../components/motion/AutoHeight'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { PickerModal } from '../../../components/sheets/PickerModal'
import { SwitchRow } from '../../../host-screen/workspace-options/workspace-option-rows'
import { SettingsNote, SettingsSection } from '../../../settings/settings-screen-frame'
import {
  loadCustomKeys,
  saveCustomKeys,
  type CustomKey
} from '../../key-input/terminal-custom-keys'
import { DragReorderList } from '../../../components/reorder/DragReorderList'
import { useSerializedStoredState } from '../../../storage/use-serialized-stored-state'
import { stylesSheet } from './terminal-shortcut-settings-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS as TERMINAL_ACCESSORY_KEYS } from '../../key-input/terminal-key-definitions'
import {
  getDefaultTerminalAccessoryLayout,
  isDefaultTerminalAccessoryLayout,
  loadTerminalAccessoryLayout,
  reorderTerminalAccessoryBuiltInIds,
  saveTerminalAccessoryLayout,
  setTerminalAccessoryBuiltInVisible
} from '../../key-input/terminal-accessory-layout'
import { useThemedStyles } from '../../../theme/themed-styles'
import type { TerminalKeySettingsProps } from './terminal-key-settings-props'
import {
  TerminalToolbarSettingsSection,
  useTerminalToolbarShown
} from './TerminalToolbarSettingsSection'
import {
  addKeyOptions,
  keyName,
  NEW_KEY_OPTION,
  withVisibleOrder
} from './terminal-key-row-entries'
import { TerminalCustomKeysSection } from './TerminalCustomKeysSection'
import { TerminalKeyRowSwitchesSection } from './TerminalKeyRowSwitchesSection'

// Absolutely positioned DragReorderList rows require one fixed height per list.
const KEY_ROW_HEIGHT = 48

/** The Key row page: the phone toolbar, the keys under ⋯ and your own keys, then the row's switches. */
export function TerminalShortcutSettings(props: TerminalKeySettingsProps): React.JSX.Element {
  const { editing, scrollRef, scrollOffsetY, scrollContentHeight, onDragActiveChange } = props
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const hasPad = useDirectionPadAvailable()
  const hasToolbar = useTerminalToolbarShown()
  // An iPhone Duo's strip always holds the toolbar, so only a plain phone can swap it.
  const canSwapToolbar = !useNavRail() && hasToolbar
  const defaultLayout = useCallback(() => getDefaultTerminalAccessoryLayout(hasPad), [hasPad])
  const loadShortcutLayout = useCallback(() => loadTerminalAccessoryLayout(hasPad), [hasPad])
  const {
    value: customKeys,
    update: updateCustomKeys,
    refresh: refreshCustomKeys,
    adoptStored: adoptStoredCustomKeys
  } = useSerializedStoredState<CustomKey[]>([], loadCustomKeys, saveCustomKeys)
  const [showCustomKeyModal, setShowCustomKeyModal] = useState(false)
  const [addPickerOpen, setAddPickerOpen] = useState(false)
  const [askingReset, setAskingReset] = useState(false)
  // A new key's sheet waits for the picker to finish closing: iOS presents one sheet at a time.
  const [newKeyAfterPicker, setNewKeyAfterPicker] = useState(false)
  const {
    value: shortcutLayout,
    update: updateLayout,
    refresh: refreshShortcutLayout
  } = useSerializedStoredState(defaultLayout, loadShortcutLayout, saveTerminalAccessoryLayout)

  useFocusEffect(
    useCallback(() => {
      refreshShortcutLayout()
      refreshCustomKeys()
    }, [refreshShortcutLayout, refreshCustomKeys])
  )

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
      if (s === 'active') {
        refreshShortcutLayout()
        refreshCustomKeys()
      }
    })
    return () => sub.remove()
  }, [refreshShortcutLayout, refreshCustomKeys])

  const { shownKeys, hiddenKeys } = useMemo(() => {
    const byId = new Map(TERMINAL_ACCESSORY_KEYS.map((key) => [key.id, key]))
    const visible = new Set(shortcutLayout.visibleBuiltInIds)
    const ordered = shortcutLayout.orderedBuiltInIds.flatMap((id) => {
      const key = byId.get(id)
      return key ? [key] : []
    })
    return {
      shownKeys: ordered.filter((key) => visible.has(key.id)),
      hiddenKeys: ordered.filter((key) => !visible.has(key.id))
    }
  }, [shortcutLayout.orderedBuiltInIds, shortcutLayout.visibleBuiltInIds])
  const shownCustomKeys = customKeys.filter((key) => key.visible !== false)
  const hiddenCustomKeys = customKeys.filter((key) => key.visible === false)

  const reorderShownKeys = useCallback(
    (orderedKeys: string[]) =>
      updateLayout((current) =>
        reorderTerminalAccessoryBuiltInIds(
          current,
          withVisibleOrder(
            current.orderedBuiltInIds,
            new Set(current.visibleBuiltInIds),
            orderedKeys
          )
        )
      ),
    [updateLayout]
  )

  const addOptions = addKeyOptions(hiddenKeys, hiddenCustomKeys, t)
  const addKey = (value: string) => {
    setAddPickerOpen(false)
    if (value === NEW_KEY_OPTION) {
      setNewKeyAfterPicker(true)
    } else if (value.startsWith('builtin:')) {
      const id = value.slice('builtin:'.length)
      updateLayout((current) => setTerminalAccessoryBuiltInVisible(current, id, true))
    } else {
      const id = value.slice('custom:'.length)
      updateCustomKeys((current) =>
        current.map((key) => (key.id === id ? { ...key, visible: true } : key))
      )
    }
  }

  const removeLabel = t('components.terminalShortcutSettings.remove', 'Remove')

  return (
    <>
      {canSwapToolbar ? (
        <SettingsSection first>
          <SwitchRow
            label={t('components.terminalClassicInput.title', 'Show input field')}
            detail={t(
              'components.terminalClassicInput.subtitle',
              'Type in a field under a scrolling key row. Replaces the toolbar.'
            )}
            value={shortcutLayout.classicInput === true}
            onChange={(enabled) =>
              updateLayout((current) => ({ ...current, classicInput: enabled }))
            }
          />
        </SettingsSection>
      ) : null}
      {hasToolbar && !(canSwapToolbar && shortcutLayout.classicInput) ? (
        <TerminalToolbarSettingsSection
          {...props}
          first={!canSwapToolbar}
          toolbarItemIds={shortcutLayout.toolbarItemIds}
          customKeys={customKeys}
          updateLayout={updateLayout}
          adoptStoredCustomKeys={adoptStoredCustomKeys}
        />
      ) : null}
      <SettingsSection
        first={!hasToolbar}
        title={t('components.terminalShortcutSettings.moreKeys', 'More keys')}
        footer={
          <Presence>
            {editing ? null : (
              <SettingsNote>
                {t(
                  'components.terminalShortcutSettings.swipeToRemove',
                  'Swipe a key left to remove it.'
                )}
              </SettingsNote>
            )}
          </Presence>
        }
      >
        {editing ? (
          <DragReorderList
            key="builtIn"
            items={shownKeys}
            itemKey={(key) => key.id}
            rowHeight={KEY_ROW_HEIGHT}
            scrollRef={scrollRef}
            scrollOffsetY={scrollOffsetY}
            scrollContentHeight={scrollContentHeight}
            onDragActiveChange={onDragActiveChange}
            onReorder={reorderShownKeys}
            renderRow={(key) => {
              const { title, glyph } = keyName(key)
              return (
                <View style={styles.reorderRowContent}>
                  <Text style={[styles.rowLabel, styles.rowContent]} numberOfLines={1}>
                    {title}
                  </Text>
                  {glyph ? <Text style={styles.rowValue}>{glyph}</Text> : null}
                </View>
              )
            }}
          />
        ) : (
          shownKeys.map((key) => {
            const { title, glyph } = keyName(key)
            return (
              <SwipeRowActions
                key={key.id}
                trailingRemoves
                trailing={{
                  label: removeLabel,
                  accessibilityLabel: t(
                    'components.terminalShortcutSettings.removeShortcut',
                    'Remove {{label}}',
                    { label: title }
                  ),
                  icon: CircleMinus,
                  background: colors.textMuted,
                  foreground: colors.onAccent,
                  onPress: () =>
                    updateLayout((current) =>
                      setTerminalAccessoryBuiltInVisible(current, key.id, false)
                    )
                }}
              >
                {() => <ListRow title={title} value={glyph} />}
              </SwipeRowActions>
            )
          })
        )}
        <ListRow
          key="add"
          title={t('components.terminalShortcutSettings.addKey', 'Add a key')}
          accent
          onPress={() =>
            addOptions.length > 1 ? setAddPickerOpen(true) : setShowCustomKeyModal(true)
          }
        />
      </SettingsSection>

      {shownCustomKeys.length > 0 ? (
        <TerminalCustomKeysSection
          {...props}
          shownKeys={shownCustomKeys}
          updateCustomKeys={updateCustomKeys}
        />
      ) : null}

      <TerminalKeyRowSwitchesSection
        layout={shortcutLayout}
        hasPad={hasPad}
        updateLayout={updateLayout}
      />

      <Presence>
        {isDefaultTerminalAccessoryLayout(shortcutLayout, hasPad) ? null : (
          <SettingsSection>
            <ListRow
              key="reset"
              title={t('components.terminalShortcutSettings.resetKeys', 'Reset keys')}
              onPress={() => setAskingReset(true)}
            />
          </SettingsSection>
        )}
      </Presence>

      <ConfirmModal
        visible={askingReset}
        title={t('components.terminalShortcutSettings.resetTitle', 'Reset the key row?')}
        message={t(
          'components.terminalShortcutSettings.resetMessage',
          'The toolbar, the keys and their order go back to the defaults. Your own keys stay.'
        )}
        destructive
        confirmLabel={t('components.terminalShortcutSettings.resetKeys', 'Reset keys')}
        onConfirm={() => {
          setAskingReset(false)
          // Resetting the keys leaves the input field and Smart rail settings alone.
          updateLayout((current) => ({
            ...defaultLayout(),
            smartRail: current.smartRail,
            classicInput: current.classicInput
          }))
        }}
        onCancel={() => setAskingReset(false)}
      />

      <PickerModal
        visible={addPickerOpen}
        title={t('components.terminalShortcutSettings.addKey', 'Add a key')}
        options={addOptions}
        selected=""
        onSelect={addKey}
        onClose={() => setAddPickerOpen(false)}
        onAfterClose={() => {
          if (newKeyAfterPicker) {
            setNewKeyAfterPicker(false)
            setShowCustomKeyModal(true)
          }
        }}
      />
      <CustomKeyModal
        visible={showCustomKeyModal}
        onClose={() => setShowCustomKeyModal(false)}
        onKeysChanged={adoptStoredCustomKeys}
      />
    </>
  )
}
