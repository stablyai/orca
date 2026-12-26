import { useCallback } from 'react'
import { Text, View } from 'react-native'
import { CircleMinus, Trash2 } from 'lucide-react-native'
import { ListRow } from '../../../components/list/ListGroup'
import { SwipeRowActions } from '../../../components/list/SwipeRowActions'
import { DragReorderList } from '../../../components/reorder/DragReorderList'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { SettingsSection } from '../../../settings/settings-screen-frame'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { CustomKey } from '../../key-input/terminal-custom-keys'
import { customKeyBytes, withVisibleOrder } from './terminal-key-row-entries'
import type { TerminalKeySettingsProps } from './terminal-key-settings-props'
import { stylesSheet } from './terminal-shortcut-settings-styles'

const CUSTOM_KEY_ROW_HEIGHT = 60

/** Your own keys on the row: swipe one to remove or delete it, drag to reorder. */
export function TerminalCustomKeysSection({
  editing,
  scrollRef,
  scrollOffsetY,
  scrollContentHeight,
  onDragActiveChange,
  shownKeys,
  updateCustomKeys
}: TerminalKeySettingsProps & {
  shownKeys: CustomKey[]
  updateCustomKeys: (change: (current: CustomKey[]) => CustomKey[]) => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const reorderCustomKeys = useCallback(
    (orderedKeys: string[]) =>
      updateCustomKeys((current) => {
        const ids = withVisibleOrder(
          current.map((key) => key.id),
          new Set(current.filter((key) => key.visible !== false).map((key) => key.id)),
          orderedKeys
        )
        const byId = new Map(current.map((key) => [key.id, key]))
        const reordered = ids.flatMap((id) => {
          const key = byId.get(id)
          return key ? [key] : []
        })
        return reordered.length === current.length ? reordered : current
      }),
    [updateCustomKeys]
  )

  const removeLabel = t('components.terminalShortcutSettings.remove', 'Remove')
  const deleteLabel = t('components.terminalShortcutSettings.delete', 'Delete')
  return (
    <SettingsSection title={t('components.terminalShortcutSettings.yourKeys', 'Your keys')}>
      {editing ? (
        <DragReorderList
          key="custom"
          items={shownKeys}
          itemKey={(key) => key.id}
          rowHeight={CUSTOM_KEY_ROW_HEIGHT}
          scrollRef={scrollRef}
          scrollOffsetY={scrollOffsetY}
          scrollContentHeight={scrollContentHeight}
          onDragActiveChange={onDragActiveChange}
          onReorder={reorderCustomKeys}
          renderRow={(key) => (
            <View style={styles.reorderRowContent}>
              <View style={styles.rowContent}>
                <Text style={[styles.rowLabel, styles.rowLabelEmphasis]} numberOfLines={1}>
                  {key.label}
                </Text>
                <Text style={styles.rowSublabel} numberOfLines={1}>
                  {customKeyBytes(key)}
                </Text>
              </View>
            </View>
          )}
        />
      ) : (
        shownKeys.map((key) => (
          <SwipeRowActions
            key={key.id}
            // Remove takes it off the row (Add a key brings it back); Delete forgets it.
            trailing={[
              {
                label: removeLabel,
                accessibilityLabel: t(
                  'components.terminalShortcutSettings.removeShortcut',
                  'Remove {{label}}',
                  { label: key.label }
                ),
                icon: CircleMinus,
                background: colors.textMuted,
                foreground: colors.onAccent,
                onPress: () =>
                  updateCustomKeys((current) =>
                    current.map((k) => (k.id === key.id ? { ...k, visible: false } : k))
                  )
              },
              {
                label: deleteLabel,
                accessibilityLabel: t(
                  'components.terminalShortcutSettings.deleteKey',
                  'Delete {{label}}',
                  { label: key.label }
                ),
                icon: Trash2,
                background: colors.statusRed,
                foreground: colors.onStatusRed,
                onPress: () => updateCustomKeys((current) => current.filter((k) => k.id !== key.id))
              }
            ]}
          >
            {() => <ListRow title={key.label} />}
          </SwipeRowActions>
        ))
      )}
    </SettingsSection>
  )
}
