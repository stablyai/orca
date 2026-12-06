import { useCallback, useMemo, useState } from 'react'
import { SheetHeader as BackSheetHeader } from '../../../components/nav-bar/SheetHeader'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { SegmentedControl } from '../../../ui/components/SegmentedControl'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { SheetField, SheetForm } from '../../../ui/components/sheet-form'
import { Text } from '../../../ui/components/Text'
import { TextField } from '../../../ui/components/TextField'
import { cn, MotionSurface, Pressable, TextInput, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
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
import { updateStoredCustomKeys, type CustomKey } from '../../key-input/terminal-custom-keys'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

type Kind = 'combo' | 'text'

// Alt/Option sends the ESC prefix a terminal reads; Cmd is absent because macOS takes it before the shell.
const SHORTCUT_MODIFIERS: { id: TerminalShortcutModifier; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
  { id: 'shift', label: 'Shift' }
]

// Fixed grids per group; ragged wrapping clipped F7–F12.
function specialKeyGroups(t: Translate) {
  return [
    {
      id: 'editing',
      title: t('components.customKeyModal.editing', 'Editing'),
      ids: ['escape', 'tab', 'enter', 'backspace', 'delete', 'insert', 'space'],
      columns: 4
    },
    {
      id: 'navigation',
      title: t('components.customKeyModal.navigation', 'Navigation'),
      ids: ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight', 'home', 'end', 'pageUp', 'pageDown'],
      columns: 4
    },
    {
      id: 'function',
      title: t('components.customKeyModal.function', 'Function'),
      ids: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12'],
      columns: 6
    }
  ]
}

const SPECIAL_KEY_BY_ID: Record<string, TerminalShortcutSpecialKey> = Object.fromEntries(
  TERMINAL_SHORTCUT_SPECIAL_KEYS.map((key) => [key.id, key])
)

function keyLabel(key: string): string {
  return SPECIAL_KEY_BY_ID[key]?.label ?? key.toUpperCase()
}

type Props = {
  visible: boolean
  onClose: () => void
  onKeysChanged: (keys: CustomKey[]) => void
}

// Add a key to the terminal's row: a key combo built from switches, or text to type.
export function CustomKeyModal({ visible, onClose, onKeysChanged }: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [kind, setKind] = useState<Kind>('combo')
  const [pickingKey, setPickingKey] = useState(false)
  const [shortcutKey, setShortcutKey] = useState('c')
  const [shortcutModifiers, setShortcutModifiers] = useState<TerminalShortcutModifier[]>(['ctrl'])
  const [macroLabel, setMacroLabel] = useState('')
  const [macroText, setMacroText] = useState('')
  const [macroEnter, setMacroEnter] = useState(true)
  const [previousVisible, setPreviousVisible] = useState(visible)

  // Reset the draft as it opens, not as it closes, so the slide-out keeps what it showed.
  if (visible !== previousVisible) {
    setPreviousVisible(visible)
    if (visible) {
      setKind('combo')
      setPickingKey(false)
      setShortcutKey('c')
      setShortcutModifiers(['ctrl'])
      setMacroLabel('')
      setMacroText('')
      setMacroEnter(true)
    }
  }

  const addKey = useCallback(
    async (key: Omit<CustomKey, 'id'>) => {
      const newKey: CustomKey = { ...key, id: `custom-${Date.now()}` }
      let updated: CustomKey[]
      // Page storage can refuse a write (size, unseeded key); keep the sheet open rather than claim it saved.
      try {
        updated = await updateStoredCustomKeys((keys) => [...keys, newKey])
      } catch (error) {
        console.warn('[custom-keys] the store would not take this key', error)
        return
      }
      onKeysChanged(updated)
      onClose()
    },
    [onClose, onKeysChanged]
  )

  const shortcut = useMemo(
    () => buildTerminalShortcutKey({ key: shortcutKey, modifiers: shortcutModifiers }),
    [shortcutKey, shortcutModifiers]
  )
  const macroName = macroLabel.trim() || macroText.trim().slice(0, 12)
  const canAdd = kind === 'combo' ? shortcut !== null : macroText.trim().length > 0

  const add = () => {
    if (kind === 'combo') {
      if (shortcut) {
        void addKey({ label: shortcut.label, bytes: shortcut.bytes, enter: false })
      }
      return
    }
    if (macroName && macroText) {
      void addKey({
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

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      detent="large"
      header={
        pickingKey ? (
          // Not in Paper: a page pushed inside the sheet keeps the back chevron.
          <BackSheetHeader
            title={t('components.customKeyModal.key', 'Key')}
            onBack={{ label: t('common.back', 'Back'), onPress: () => setPickingKey(false) }}
          />
        ) : (
          <SheetHeader
            kind="form"
            title={t('components.customKeyModal.title', 'Add a key')}
            cancel={{ label: t('common.cancel', 'Cancel'), onPress: onClose }}
            confirm={{
              label: t('components.customKeyModal.add', 'Add'),
              onPress: add,
              disabled: !canAdd
            }}
          />
        )
      }
    >
      {pickingKey ? (
        <View className="pb-6">
          <SheetForm>
            <SheetField
              label={t('components.customKeyModal.letterOrSymbol', 'Letter, number or symbol')}
            >
              <TextInput
                // Paper's field fill; the key shows large so the capture reads at a glance.
                className="h-14 rounded-md bg-fill px-3 text-center font-mono text-title font-semibold text-foreground"
                placeholderTextColor={colors.faintForeground}
                selectionColor={colors.brand}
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
            </SheetField>
            {specialKeyGroups(t).map((group) => (
              <SheetField key={group.id} label={group.title}>
                {/* Each cell's own 2 inset makes the 4 gap, so the grid's edges line up with the field. */}
                <View className="-m-0.5 flex-row flex-wrap">
                  {group.ids.map((id) => {
                    const key = SPECIAL_KEY_BY_ID[id]
                    if (!key) {
                      return null
                    }
                    const selected = shortcutKey === id
                    return (
                      <View
                        key={id}
                        className="p-0.5"
                        style={{ flexBasis: `${100 / group.columns}%` }}
                      >
                        <Pressable
                          onPress={() => pickKey(id)}
                          accessibilityRole="button"
                          accessibilityLabel={terminalSpecialKeyAccessibilityLabel(id, t)}
                          accessibilityState={{ selected }}
                        >
                          {({ pressed }) => (
                            <MotionSurface
                              className={cn(
                                'h-11 items-center justify-center rounded-md',
                                selected && 'bg-primary'
                              )}
                              style={
                                selected
                                  ? undefined
                                  : pressFillStyle(pressed, colors.fillPressed, colors.fill)
                              }
                            >
                              <Text
                                variant="mono"
                                weight="semibold"
                                tone={selected ? 'onPrimary' : 'foreground'}
                              >
                                {key.label}
                              </Text>
                            </MotionSurface>
                          )}
                        </Pressable>
                      </View>
                    )
                  })}
                </View>
              </SheetField>
            ))}
          </SheetForm>
        </View>
      ) : (
        <View className="pb-6">
          {/* What the new key will read, kept as a line even when empty so switching kinds doesn't move the form. */}
          <Text variant="mono" tone="muted" numberOfLines={1} className="h-4.5 px-4 text-center">
            {kind === 'combo' ? (shortcut?.label ?? '') : macroName}
          </Text>
          <View className="px-4 pt-3">
            <SegmentedControl
              segments={[
                { value: 'combo', label: t('components.customKeyModal.keyCombo', 'Key combo') },
                { value: 'text', label: t('components.customKeyModal.text', 'Text') }
              ]}
              selected={kind}
              onSelect={setKind}
            />
          </View>
          {kind === 'combo' ? (
            <ListSection variant="plain" className="pt-2">
              {[
                ...SHORTCUT_MODIFIERS.map((modifier) => (
                  <ListRow
                    key={modifier.id}
                    title={modifier.label}
                    toggle={{
                      accessibilityLabel: modifier.label,
                      value: shortcutModifiers.includes(modifier.id),
                      onValueChange: (on) => toggleModifier(modifier.id, on)
                    }}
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
            </ListSection>
          ) : (
            <>
              <SheetForm>
                <TextField
                  mono
                  label={t('components.customKeyModal.text', 'Text')}
                  value={macroText}
                  onChangeText={setMacroText}
                  placeholder={t('components.customKeyModal.commandPlaceholder', 'e.g. pnpm build')}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <TextField
                  label={t('components.customKeyModal.name', 'Name on the key')}
                  value={macroLabel}
                  onChangeText={setMacroLabel}
                  placeholder={
                    macroText.trim().slice(0, 12) ||
                    t('components.customKeyModal.labelPlaceholder', 'e.g. Build')
                  }
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </SheetForm>
              <ListSection variant="plain" className="pt-4">
                <ListRow
                  title={t('components.customKeyModal.pressEnter', 'Press Enter')}
                  toggle={{
                    accessibilityLabel: t('components.customKeyModal.pressEnter', 'Press Enter'),
                    value: macroEnter,
                    onValueChange: setMacroEnter
                  }}
                />
              </ListSection>
            </>
          )}
        </View>
      )}
    </Sheet>
  )
}
