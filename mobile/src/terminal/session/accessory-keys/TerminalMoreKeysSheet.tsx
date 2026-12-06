import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ClipboardPaste, Image, Monitor, Paperclip, Plus } from 'lucide-react-native'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { Sheet } from '../../../ui/components/Sheet'
import { SheetHeader } from '../../../ui/components/sheet-header'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { cn, Pressable, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  TERMINAL_SHORTCUT_SPECIAL_KEY_DEFINITIONS as TERMINAL_SHORTCUT_SPECIAL_KEYS,
  terminalAccessoryKeyAccessibilityLabel,
  terminalSpecialKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import type { CustomKey } from '../../key-input/terminal-custom-keys'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { KeyCap } from './terminal-key-cap'
import { PHONE_DOCK_SHORTCUTS, phoneDockShortcutLabel } from './phone-dock-shortcuts'

const EXTRA_KEY_IDS = new Set([
  'home',
  'end',
  'pageUp',
  'pageDown',
  'insert',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12'
])
const EXTRA_KEYS = TERMINAL_SHORTCUT_SPECIAL_KEYS.filter((key) => EXTRA_KEY_IDS.has(key.id))
const SHIFT_TAB = TERMINAL_ACCESSORY_KEY_DEFINITIONS.find((key) => key.id === 'shiftTab')!

// What a Ctrl combo does, so the sheet names it rather than spelling the chord.
function shortcutName(t: Translate, id: string): string | null {
  switch (id) {
    case 'ctrlC':
      return t('session.terminalMoreKeys.interrupt', 'Interrupt')
    case 'ctrlD':
      return t('session.terminalMoreKeys.endOfInput', 'End of input')
    case 'ctrlL':
      return t('session.terminalMoreKeys.clearScreen', 'Clear screen')
    case 'ctrlZ':
      return t('session.terminalMoreKeys.suspend', 'Suspend')
    case 'ctrlR':
      return t('session.terminalMoreKeys.searchHistory', 'Search history')
    case 'ctrlA':
      return t('session.terminalMoreKeys.lineStart', 'Start of line')
    case 'ctrlE':
      return t('session.terminalMoreKeys.lineEnd', 'End of line')
    case 'ctrlW':
      return t('session.terminalMoreKeys.deleteWord', 'Delete word')
    case 'ctrlU':
      return t('session.terminalMoreKeys.deleteLine', 'Delete to line start')
    default:
      return null
  }
}

type TerminalMoreKeysSheetProps = {
  /** Keys the current row already shows, which the sheet leaves out. */
  readonly rowKeyIds: ReadonlySet<string>
  /** The phone's scrolling key row, shown first; null where the dock shows it. */
  readonly keyRow: ReactNode
  /** A ✕ in the header, for the phone's fixed bar. */
  readonly showClose: boolean
  readonly visible: boolean
  readonly onClose: () => void
  readonly canSend: boolean
  readonly canPaste: boolean
  readonly isAttaching: boolean
  readonly isAttachmentBusy: boolean
  readonly phoneDisplay: boolean
  readonly builtInKeys: readonly TerminalAccessoryKey[]
  readonly customKeys: readonly CustomKey[]
  readonly onPaste: () => void
  readonly onAttachImage: () => void
  readonly onAttachFile: () => void
  readonly onToggleDisplay: () => void
  readonly onBuiltInKey: (key: TerminalAccessoryKey) => void
  readonly onSpecialKey: (id: string) => void
  readonly onCustomKey: (key: CustomKey) => void
  readonly onDeleteCustomKey: (key: CustomKey) => void
  readonly onAddCustomKey: () => void
}

// Everything the key row leaves out: clipboard, attachments, desktop width, named shortcuts, the rest of the keys and the user's own.
export function TerminalMoreKeysSheet({
  visible,
  onClose,
  canSend,
  canPaste,
  isAttaching,
  isAttachmentBusy,
  phoneDisplay,
  rowKeyIds,
  keyRow,
  showClose,
  builtInKeys,
  customKeys,
  onPaste,
  onAttachImage,
  onAttachFile,
  onToggleDisplay,
  onBuiltInKey,
  onSpecialKey,
  onCustomKey,
  onDeleteCustomKey,
  onAddCustomKey
}: TerminalMoreKeysSheetProps): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // Pickers and modals open after the sheet is gone so they never stack under it.
  const afterCloseRef = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    // A phone reopen interrupts the close, so its deferred action no longer belongs to this sheet.
    if (showClose && visible) {
      afterCloseRef.current = null
    }
  }, [showClose, visible])
  const closeThen = (action: () => void) => {
    if (showClose && afterCloseRef.current) {
      return
    }
    afterCloseRef.current = action
    onClose()
  }
  const sheetKeys = builtInKeys.filter((key) => !rowKeyIds.has(key.id))
  const shortcuts = showClose
    ? PHONE_DOCK_SHORTCUTS.map((key) => ({ key, name: key.label }))
    : sheetKeys.flatMap((key) => {
        const name = shortcutName(t, key.id)
        return name === null ? [] : [{ key, name }]
      })
  const keys = sheetKeys.filter((key) => shortcutName(t, key.id) === null)
  if (showClose && !keys.some((key) => key.id === SHIFT_TAB.id)) {
    keys.unshift(SHIFT_TAB)
  }

  const shortcutSection = shortcuts.length > 0 && (
    <ListSection variant="plain" header={t('session.terminalMoreKeys.shortcuts', 'Shortcuts')}>
      {shortcuts.map(({ key: shortcut, name }) => (
        <ListRow
          key={shortcut.id}
          title={name}
          accessibilityLabel={showClose ? phoneDockShortcutLabel(shortcut, t) : undefined}
          value={showClose ? undefined : shortcut.label.replace('Ctrl+', '⌃')}
          disabled={!canSend}
          onPress={() => {
            onBuiltInKey(shortcut)
            onClose()
          }}
        />
      ))}
    </ListSection>
  )

  const key = (id: string, label: string, accessibilityLabel: string, onPress: () => void) => (
    <Pressable
      key={id}
      disabled={!canSend}
      onPress={() => {
        onPress()
        onClose()
      }}
      accessibilityRole="button"
      accessibilityLabel={t('session.terminalMoreKeys.sendKey', 'Send {{label}}', {
        label: accessibilityLabel
      })}
    >
      {({ pressed }) => (
        <KeyCap pressed={pressed} disabled={!canSend} className={KEY_CLASS}>
          <Text variant="mono" weight="medium">
            {label}
          </Text>
        </KeyCap>
      )}
    </Pressable>
  )

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      // Long: keys, shortcuts and your keys; the medium half would hide most of them.
      detent="large"
      onAfterClose={() => {
        const run = afterCloseRef.current
        afterCloseRef.current = null
        run?.()
      }}
      header={
        <SheetHeader
          kind="picker"
          title={t('session.terminalMoreKeys.title', 'More keys')}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      <View className="pb-4">
        {showClose && shortcutSection}
        {keyRow}
        <ListSection variant="plain" first={!showClose}>
          {canPaste ? (
            <ListRow
              key="paste"
              title={t('session.terminalMoreKeys.paste', 'Paste')}
              leading={{ kind: 'icon', icon: ClipboardPaste }}
              disabled={!canSend}
              onPress={() => closeThen(onPaste)}
            />
          ) : null}
          <ListRow
            key="photo"
            title={
              isAttaching
                ? t('session.terminalLiveInputStatus.uploading', 'Uploading…')
                : t('session.terminalMoreKeys.photo', 'Photo')
            }
            leading={{ kind: 'icon', icon: Image }}
            disabled={!canSend || isAttachmentBusy}
            onPress={() => closeThen(onAttachImage)}
          />
          <ListRow
            key="file"
            title={t('session.terminalMoreKeys.file', 'File')}
            leading={{ kind: 'icon', icon: Paperclip }}
            disabled={!canSend || isAttachmentBusy}
            onPress={() => closeThen(onAttachFile)}
          />
          <ListRow
            key="width"
            title={t('session.terminalMoreKeys.desktopWidth', 'Desktop width')}
            leading={{ kind: 'icon', icon: Monitor }}
            disabled={!canSend}
            toggle={{
              accessibilityLabel: t('session.terminalMoreKeys.desktopWidth', 'Desktop width'),
              value: !phoneDisplay,
              disabled: !canSend,
              onValueChange: () => onToggleDisplay()
            }}
          />
        </ListSection>
        {!showClose && shortcutSection}
        <KeyGrid title={t('session.terminalMoreKeys.keys', 'Keys')}>
          {keys.map((k) =>
            key(k.id, k.label, terminalAccessoryKeyAccessibilityLabel(k, t) ?? k.label, () =>
              onBuiltInKey(k)
            )
          )}
          {EXTRA_KEYS.map((k) =>
            key(k.id, k.label, terminalSpecialKeyAccessibilityLabel(k.id, t), () =>
              onSpecialKey(k.id)
            )
          )}
        </KeyGrid>
        <KeyGrid title={t('session.terminalMoreKeys.yourKeys', 'Your keys')}>
          {customKeys.map((custom) => (
            <Pressable
              key={custom.id}
              className="max-w-full"
              disabled={!canSend}
              onPress={() => {
                onCustomKey(custom)
                onClose()
              }}
              onLongPress={() => {
                triggerMediumImpact()
                closeThen(() => onDeleteCustomKey(custom))
              }}
              delayLongPress={400}
              accessibilityRole="button"
              accessibilityLabel={t('session.terminalMoreKeys.sendKey', 'Send {{label}}', {
                label: custom.label
              })}
              accessibilityHint={t(
                'session.terminalMoreKeys.deleteKeyHint',
                'Long press to delete this key'
              )}
            >
              {({ pressed }) => (
                // The user's own keys carry an edge, told apart from the built-in ones.
                <KeyCap
                  pressed={pressed}
                  disabled={!canSend}
                  className={cn(KEY_CLASS, 'border border-separator')}
                >
                  <Text variant="mono" weight="medium" numberOfLines={1}>
                    {custom.label}
                  </Text>
                </KeyCap>
              )}
            </Pressable>
          ))}
          <Pressable
            onPress={() => closeThen(onAddCustomKey)}
            accessibilityRole="button"
            accessibilityLabel={t('session.terminalMoreKeys.addCustomKey', 'Add custom key')}
          >
            {({ pressed }) => (
              <KeyCap pressed={pressed} tone="clear" className={KEY_CLASS}>
                <Icon icon={Plus} size={16} color={colors.mutedForeground} />
                <Text variant="mono" weight="medium" tone="muted">
                  {t('session.terminalMoreKeys.add', 'Add')}
                </Text>
              </KeyCap>
            )}
          </Pressable>
        </KeyGrid>
      </View>
    </Sheet>
  )
}

// A compact 32 control (Paper).
const KEY_CLASS = 'h-8 min-w-9 gap-1 rounded-md px-2'

// A titled grid of keys: the section header's look (Paper ListSection, plain), keys 8 apart.
function KeyGrid({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View>
      <View className="px-4 pt-6 pb-2">
        <Text variant="footnote" tone="muted" accessibilityRole="header">
          {title}
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-2 px-4">{children}</View>
    </View>
  )
}
