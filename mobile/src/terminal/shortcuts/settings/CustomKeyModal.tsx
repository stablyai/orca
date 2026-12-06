import { useCallback, useMemo, useState } from 'react'
import { View, Text, Pressable } from 'react-native'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { TextField } from '../../../components/composer-input/TextField'
import { FieldTextInput } from '../../../components/composer-input/FieldTextInput'
import { MobileSegmentedControl } from '../../../components/controls/MobileSegmentedControl'
import { MobileSwitch } from '../../../components/controls/MobileSwitch'
import { ListGroup, ListRow, SectionHeader } from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import {
  customKeyEditDraft,
  customKeyModalTitle,
  customKeySaveLabel,
  replaceCustomKeyPreservingId,
  specialKeyGroups
} from '../../../components/custom-key-edit'
import {
  buildTerminalShortcutKey,
  normalizeShortcutKeyInput,
  type TerminalShortcutModifier,
  type TerminalShortcutSpecialKey
} from '../../key-input/terminal-accessory-keys'
import {
  TERMINAL_SHORTCUT_SPECIAL_KEY_DEFINITIONS as TERMINAL_SHORTCUT_SPECIAL_KEYS,
  terminalSpecialKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import { customKeyModalStylesSheet } from './CustomKeyModal.styles'
import { updateStoredCustomKeys, type CustomKey } from '../../key-input/terminal-custom-keys'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'

type Kind = 'combo' | 'text'

// Alt/Option sends the ESC prefix a terminal reads; Cmd is absent because macOS takes it before the shell.
const SHORTCUT_MODIFIERS: { id: TerminalShortcutModifier; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
  { id: 'shift', label: 'Shift' }
]

const SPECIAL_KEY_BY_ID: Record<string, TerminalShortcutSpecialKey> = Object.fromEntries(
  TERMINAL_SHORTCUT_SPECIAL_KEYS.map((key) => [key.id, key])
)

function keyLabel(key: string): string {
  return SPECIAL_KEY_BY_ID[key]?.label ?? key.toUpperCase()
}

function kindFromDraft(step: ReturnType<typeof customKeyEditDraft>['step']): Kind {
  return step === 'text-macro' ? 'text' : 'combo'
}

type Props = {
  visible: boolean
  onClose: () => void
  onKeysChanged: (keys: CustomKey[]) => void
  editingKey?: CustomKey | null
}

// Add or edit a key on the terminal's row: a key combo built from switches, or text to type.
export function CustomKeyModal({ visible, onClose, onKeysChanged, editingKey = null }: Props) {
  const styles = useThemedStyles(customKeyModalStylesSheet)
  const t = useMobileTranslation()
  const openingDraft = customKeyEditDraft(editingKey)
  const [kind, setKind] = useState<Kind>(kindFromDraft(openingDraft.step))
  const [pickingKey, setPickingKey] = useState(false)
  const [shortcutKey, setShortcutKey] = useState(openingDraft.shortcutKey)
  const [shortcutModifiers, setShortcutModifiers] = useState<TerminalShortcutModifier[]>(
    openingDraft.shortcutModifiers
  )
  const [macroLabel, setMacroLabel] = useState(openingDraft.macroLabel)
  const [macroText, setMacroText] = useState(openingDraft.macroText)
  const [macroEnter, setMacroEnter] = useState(openingDraft.macroEnter)
  const [previousVisible, setPreviousVisible] = useState(visible)
  const [previousEditingId, setPreviousEditingId] = useState(editingKey?.id ?? null)

  // Reset draft before opening commit to avoid old-key flash; retain close state through slide-out.
  const nextEditingId = editingKey?.id ?? null
  if (visible !== previousVisible || nextEditingId !== previousEditingId) {
    setPreviousVisible(visible)
    setPreviousEditingId(nextEditingId)
    if (visible) {
      const draft = customKeyEditDraft(editingKey)
      setKind(kindFromDraft(draft.step))
      setPickingKey(false)
      setShortcutKey(draft.shortcutKey)
      setShortcutModifiers(draft.shortcutModifiers)
      setMacroLabel(draft.macroLabel)
      setMacroText(draft.macroText)
      setMacroEnter(draft.macroEnter)
    }
  }

  const saveKey = useCallback(
    async (key: Omit<CustomKey, 'id'>) => {
      let updated: CustomKey[]
      // Page storage can refuse size/unseeded-key writes (ruling 33.6); keep the sheet open rather than claim it saved.
      try {
        updated = await updateStoredCustomKeys((keys) =>
          editingKey
            ? replaceCustomKeyPreservingId(keys, { ...editingKey, ...key, id: editingKey.id })
            : [...keys, { ...key, id: `custom-${Date.now()}` }]
        )
      } catch (error) {
        console.warn('[custom-keys] the store would not take this key', error)
        return
      }
      onKeysChanged(updated)
      onClose()
    },
    [editingKey, onClose, onKeysChanged]
  )

  const shortcut = useMemo(
    () => buildTerminalShortcutKey({ key: shortcutKey, modifiers: shortcutModifiers }),
    [shortcutKey, shortcutModifiers]
  )
  const macroName = macroLabel.trim() || macroText.trim().slice(0, 12)
  const canSave = kind === 'combo' ? shortcut !== null : macroText.trim().length > 0
  const editing = editingKey != null

  const save = () => {
    if (kind === 'combo') {
      if (shortcut) {
        void saveKey({ label: shortcut.label, bytes: shortcut.bytes, enter: false })
      }
      return
    }
    if (macroName && macroText) {
      void saveKey({
        label: macroName,
        bytes: macroEnter ? `${macroText}\r` : macroText,
        enter: false
      })
    }
  }

  const toggleModifier = (modifier: TerminalShortcutModifier, on: boolean) =>
    setShortcutModifiers((current) =>
      on ? [...current, modifier] : current.filter((item) => item !== modifier)
    )

  const pickKey = (key: string) => {
    setShortcutKey(key)
    setPickingKey(false)
  }

  const sheetTitle = editing
    ? customKeyModalTitle(kind === 'text' ? 'text-macro' : 'shortcut-combo', true, t)
    : t('components.customKeyModal.title', 'Add a key')

  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      {pickingKey ? (
        <>
          <SheetHeader
            title={customKeyModalTitle('special-keys', editing, t)}
            onBack={{ label: t('common.back', 'Back'), onPress: () => setPickingKey(false) }}
          />
          <SectionHeader
            title={t('components.customKeyModal.letterOrSymbol', 'Letter, number or symbol')}
            first
          />
          <FieldTextInput
            style={styles.keyInput}
            // Empty, with the current key as its placeholder, so any typed character picks a new one.
            value=""
            onChangeText={(value) => {
              const next = normalizeShortcutKeyInput(value)
              if (next) {
                pickKey(next)
              }
            }}
            placeholder={shortcutKey.length === 1 ? keyLabel(shortcutKey) : 'C'}
            autoCapitalize="characters"
            autoCorrect={false}
            autoFocus
            maxLength={1}
          />
          {specialKeyGroups(t).map((group) => (
            <View key={group.id}>
              <SectionHeader title={group.title} />
              <View style={styles.keyGrid}>
                {group.ids.map((id) => {
                  const key = SPECIAL_KEY_BY_ID[id]
                  if (!key) {
                    return null
                  }
                  const selected = shortcutKey === id
                  return (
                    <View
                      key={id}
                      style={[styles.keyCellWrap, { flexBasis: `${100 / group.columns}%` }]}
                    >
                      <Pressable
                        style={({ pressed }) => [
                          styles.keyCell,
                          selected && styles.keyCellSelected,
                          pressed && !selected && styles.keyCellPressed
                        ]}
                        onPress={() => pickKey(id)}
                        accessibilityRole="button"
                        accessibilityLabel={terminalSpecialKeyAccessibilityLabel(id, t)}
                        accessibilityState={{ selected }}
                      >
                        <Text style={[styles.keyCellText, selected && styles.keyCellTextSelected]}>
                          {key.label}
                        </Text>
                      </Pressable>
                    </View>
                  )
                })}
              </View>
            </View>
          ))}
          <View style={styles.bottomSpace} />
        </>
      ) : (
        <>
          <SheetHeader
            title={sheetTitle}
            // What the key will read, kept as a line even when empty so switching kinds doesn't move the title.
            subtitle={kind === 'combo' ? (shortcut?.label ?? '') : macroName}
            leading={{ label: t('common.cancel', 'Cancel'), onPress: onClose }}
            trailing={{
              label: editing
                ? customKeySaveLabel(true, kind === 'combo' ? 'combo' : 'macro', t)
                : t('components.customKeyModal.add', 'Add'),
              onPress: save,
              disabled: !canSave
            }}
          />
          <MobileSegmentedControl
            segments={[
              { value: 'combo', label: t('components.customKeyModal.keyCombo', 'Key combo') },
              { value: 'text', label: t('components.customKeyModal.text', 'Text') }
            ]}
            selected={kind}
            onSelect={setKind}
            fill
            onSheet
            style={styles.kinds}
          />
          {kind === 'combo' ? (
            <ListGroup>
              {[
                ...SHORTCUT_MODIFIERS.map((modifier) => (
                  <ListRow
                    key={modifier.id}
                    title={modifier.label}
                    accessory={
                      <MobileSwitch
                        accessibilityLabel={modifier.label}
                        value={shortcutModifiers.includes(modifier.id)}
                        onValueChange={(on) => toggleModifier(modifier.id, on)}
                      />
                    }
                  />
                )),
                <ListRow
                  key="key"
                  title={t('components.customKeyModal.key', 'Key')}
                  value={shortcutKey ? keyLabel(shortcutKey) : undefined}
                  navigates
                  onPress={() => setPickingKey(true)}
                />
              ]}
            </ListGroup>
          ) : (
            <>
              <SectionHeader title={t('components.customKeyModal.text', 'Text')} first />
              <TextField
                monospace
                value={macroText}
                onChangeText={setMacroText}
                placeholder={t('components.customKeyModal.commandPlaceholder', 'e.g. pnpm build')}
                accessibilityLabel={t('components.customKeyModal.text', 'Text')}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <SectionHeader title={t('components.customKeyModal.name', 'Name on the key')} />
              <TextField
                value={macroLabel}
                onChangeText={setMacroLabel}
                placeholder={
                  macroText.trim().slice(0, 12) ||
                  t('components.customKeyModal.labelPlaceholder', 'e.g. Build')
                }
                accessibilityLabel={t('components.customKeyModal.name', 'Name on the key')}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <ListGroup style={styles.enterGroup}>
                <ListRow
                  title={t('components.customKeyModal.pressEnter', 'Press Enter')}
                  accessory={
                    <MobileSwitch
                      accessibilityLabel={t('components.customKeyModal.pressEnter', 'Press Enter')}
                      value={macroEnter}
                      onValueChange={setMacroEnter}
                    />
                  }
                />
              </ListGroup>
            </>
          )}
          <View style={styles.bottomSpace} />
        </>
      )}
    </BottomDrawer>
  )
}
