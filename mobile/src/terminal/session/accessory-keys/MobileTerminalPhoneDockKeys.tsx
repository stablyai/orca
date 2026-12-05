import { useCallback, useMemo, useRef } from 'react'
import type { RefObject } from 'react'
import {
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type HostInstance,
  type PressableProps,
  type ScrollViewInstance
} from 'react-native'
import { Delete, Image, Monitor, Paperclip, Plus } from 'lucide-react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { spacing, typography } from '../../../theme/mobile-theme'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import type {
  AgentSmartKey,
  AgentSmartKeySet
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import { SIDEBAR_SWIPE_OWNER_ATTRIBUTE } from '../../document/surface-input/sidebar-swipe-handoff'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import { TERMINAL_RAIL_KEY_IDS } from '../../key-input/terminal-accessory-layout'
import { isTerminalPhoneDisplayMode } from '../pane-layout/terminal-phone-display-mode'
import { MobileSessionLatchKeys } from './MobileSessionLatchKeys'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { phoneDockColumns, phoneDockOptionalKeyTypography } from './phone-dock-geometry'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import {
  PHONE_BAR_GAP,
  PHONE_DOCK_PADDING,
  PHONE_DOCK_SHORTCUT_COLUMNS,
  terminalDockStylesSheet
} from './terminal-dock-styles'
import { useTerminalKeyRowTouch, type KeyRowTouch } from './use-terminal-key-row-touch'
import { usePhoneDockKeyPresses } from './use-phone-dock-key-presses'
import { PhoneDockAction, PhoneDockKey, PhoneDockSection } from './PhoneDockKey'
import { PlacedKey, type KeyLease } from './placed-key'
import { phoneDockSpecialKeys } from './phone-dock-special-keys'
import {
  PHONE_DOCK_SHORTCUTS,
  phoneDockShortcutLabel,
  sendPhoneDockShortcut
} from './phone-dock-shortcuts'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
const BACKSPACE_KEY = builtIn('backspace')
const LEADING_EDIT_KEYS = ['escape', 'tab'].map(builtIn)
// As the ⋯ sheet's own row: Esc, Tab, Ctrl, Alt and the arrows always show (the bar has ↑ ↓ ⌫ and
// Enter), and the other built-in keys only as the key settings show and order them.
const ALWAYS_SHOWN_IDS: ReadonlySet<string> = new Set([
  ...TERMINAL_RAIL_KEY_IDS,
  'enter',
  ...PHONE_DOCK_SHORTCUTS.map((key) => key.id)
])

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>

/**
 * Everything More opens under the phone bar: Ctrl shortcuts, the rest of the keys, function keys,
 * the user's own keys and the terminal's actions. They scroll inside a fixed height, keep the
 * keyboard up, and stay open while keys are sent; pickers and dialogs close them first. Every
 * key is at least 48 pt. The nine shortcuts are pinned above the scrolling keys and actions.
 */
export function MobileTerminalPhoneDockKeys({
  controller,
  height,
  showDelete,
  smartKeys: latestSmartKeys,
  pressProps,
  onRetireKey,
  preparePress,
  keyboardPresses,
  keyboardHold,
  sendSmartKey,
  moreRef,
  onCollapse
}: {
  controller: MobileSessionController
  height: number
  /** ⌫ didn't fit the bar, so it's here; one answer decides both. */
  showDelete: boolean
  smartKeys: AgentSmartKeySet | null
  /** The bar's own press handling, for the keys that repeat while held. */
  pressProps: (
    key: TerminalAccessoryKey,
    touch: KeyRowTouch,
    lease: KeyLease | null
  ) => PressableProps
  /** Ends what a repeating key's control started, when that control leaves. */
  onRetireKey: (lease: KeyLease) => void
  /** A key with the held Shift, Ctrl or Alt, as the bar sends it. */
  preparePress: (key: TerminalAccessoryKey) => PreparedPress
  /** The bar's keyboard presses, shared so a press is owned once whichever key it's on. */
  keyboardPresses: ReturnType<typeof useKeyboardButtonPresses>
  /** The bar's keyboard hold release, which also ends a once key's lost keyboard press. */
  keyboardHold: ReturnType<typeof useKeyboardHoldRelease>
  sendSmartKey: (key: AgentSmartKey) => void
  moreRef: RefObject<HostInstance | null>
  onCollapse: () => void
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    activeHandle,
    activeHandleRef,
    canSend,
    customKeys,
    dockKeys,
    insets,
    isAttaching,
    isAttachmentBusy,
    terminalModes,
    visibleBuiltInAccessoryKeys,
    prepareAccessoryPress,
    cancelAccessoryRepeat
  } = controller
  const screen = useWindowDimensions()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const regionRef = useRef<unknown>(null)
  const touch = useTerminalKeyRowTouch({
    scrollRef,
    latest: latestSmartKeys,
    cancelAccessoryRepeat,
    vertical: true
  })
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // The page's content swipe opens the tabs sidebar; a drag through these keys only scrolls them.
  const setRegion = useCallback(
    (node: unknown) => {
      keepsKeyboard(node)
      regionRef.current = node
      if (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
        node.setAttribute(SIDEBAR_SWIPE_OWNER_ATTRIBUTE, '')
      }
    },
    [keepsKeyboard]
  )
  const once = usePhoneDockKeyPresses({
    touch,
    keyboardPresses,
    keyboardHold,
    ownsDelete: showDelete,
    regionRef,
    moreRef
  })
  const specialKeys = useMemo(() => phoneDockSpecialKeys(t), [t])

  const gridWidth = screen.width - insets.left - insets.right - 2 * PHONE_DOCK_PADDING
  const { renderedScale, fontSize } = phoneDockOptionalKeyTypography(screen.fontScale)
  const keyWidth = (columns: number, longestLabel: number, fontScale = screen.fontScale) => {
    const fitted = phoneDockColumns({
      columns,
      width: gridWidth,
      gap: PHONE_BAR_GAP,
      longestLabel,
      fontScale
    })
    return Math.floor((gridWidth - PHONE_BAR_GAP * (fitted - 1)) / fitted)
  }
  const keyStyle =
    (width?: number) =>
    ({ pressed }: { pressed: boolean }) => [
      styles.key,
      styles.phoneDockKey,
      width === undefined ? null : { width },
      pressed && styles.keyPressed,
      !canSend && styles.disabled
    ]
  const label = (text: string) => (
    <Text allowFontScaling={false} style={[styles.keyText, styles.phoneDockKeyText, { fontSize }]}>
      {text}
    </Text>
  )
  const onceKey = (
    id: string,
    width: number | undefined,
    send: () => void,
    props: PressableProps,
    children: React.ReactNode
  ) => (
    <PhoneDockKey
      key={id}
      style={keyStyle(width)}
      disabled={!canSend}
      {...once(id, send)}
      accessibilityRole="button"
      {...props}
    >
      {children}
    </PhoneDockKey>
  )
  const heldKey = (key: TerminalAccessoryKey, width: number, lease: KeyLease | null) => (
    <PhoneDockKey
      key={key.id}
      style={keyStyle(width)}
      {...pressProps(key, touch, lease)}
      // A button on the page, so Space presses it once and assistive tech names it one.
      accessibilityRole="button"
    >
      {key === BACKSPACE_KEY ? (
        <Delete size={21} color={colors.textPrimary} strokeWidth={2} />
      ) : (
        label(key.label)
      )}
    </PhoneDockKey>
  )
  const dockKey = (key: TerminalAccessoryKey, width: number) => {
    if (!key.repeatable) {
      return onceKey(
        key.id,
        width,
        () => void preparePress(key).tap(),
        { accessibilityLabel: terminalAccessoryKeyAccessibilityLabel(key, t) ?? key.label },
        label(key.label)
      )
    }
    // ⌫ leaves these keys while they stay open when it refits into the bar, so a configurable held
    // key's control retires exactly what it started. The settings-driven editing keys stay as they were.
    return TERMINAL_RAIL_KEY_IDS.has(key.id) ? (
      <PlacedKey key={key.id} id={key.id} onRetire={onRetireKey}>
        {(lease) => heldKey(key, width, lease)}
      </PlacedKey>
    ) : (
      heldKey(key, width, null)
    )
  }
  // A shortcut sends its own bytes and uses up a held Ctrl or Alt rather than adding it; a locked
  // one stays on.
  const chordWidth = Math.floor(
    (gridWidth - PHONE_BAR_GAP * (PHONE_DOCK_SHORTCUT_COLUMNS - 1)) / PHONE_DOCK_SHORTCUT_COLUMNS
  )
  // Six monospace characters, allowing 0.64 em each and room for borders and padding.
  const chordFontSize = Math.min(
    typography.titleSize,
    typography.bodySize * screen.fontScale,
    Math.floor((chordWidth - 2 * (spacing.xs + 1)) / (6 * 0.64))
  )
  const chordKey = (key: TerminalAccessoryKey) =>
    onceKey(
      key.id,
      chordWidth,
      () => sendPhoneDockShortcut(key, controller),
      {
        style: (state) => [...keyStyle(chordWidth)(state), styles.phoneDockShortcutKey],
        accessibilityLabel: phoneDockShortcutLabel(key, t)
      },
      <Text allowFontScaling={false} style={[styles.keyText, { fontSize: chordFontSize }]}>
        {key.label}
      </Text>
    )
  // Pickers and dialogs open with these closed, so nothing stacks under them.
  const closeThen = (action: () => void) => {
    onCollapse()
    action()
  }
  // A terminal-bound action only for the terminal these keys were opened on.
  const forThisTerminal = (action: (handle: string) => void) => () => {
    if (activeHandle && activeHandleRef.current === activeHandle) {
      action(activeHandle)
    }
  }
  const section = (title: string | null, children: React.ReactNode) => (
    <PhoneDockSection title={title}>{children}</PhoneDockSection>
  )
  const editWidth = keyWidth(4, 5, renderedScale)
  const functionWidth = keyWidth(4, 3, renderedScale)
  const actionWidth = keyWidth(3, 16)
  const desktopWidth = !isTerminalPhoneDisplayMode(activeHandle, terminalModes)
  const smartKeys = touch.shown
  const editingKeys = visibleBuiltInAccessoryKeys.filter((key) => !ALWAYS_SHOWN_IDS.has(key.id))
  if (!editingKeys.some((key) => key.id === 'shiftTab')) {
    editingKeys.unshift(builtIn('shiftTab'))
  }
  return (
    <View
      ref={setRegion}
      style={[styles.phoneDock, { height }]}
      role="group"
      accessibilityLabel={t('session.terminalMoreKeys.title', 'More keys')}
      {...touch.rowTouchHandlers}
    >
      <PhoneDockSection pinned title={t('session.terminalMoreKeys.shortcuts', 'Shortcuts')}>
        {PHONE_DOCK_SHORTCUTS.map(chordKey)}
      </PhoneDockSection>
      <ScrollView
        ref={scrollRef}
        style={styles.keyScroll}
        contentContainerStyle={styles.phoneDockContent}
        // Why: default tap handling makes the first key tap dismiss the keyboard and get swallowed (#5106).
        keyboardShouldPersistTaps="always"
        onScroll={touch.onScroll}
        scrollEventThrottle={16}
      >
        {section(t('session.terminalMoreKeys.keys', 'Keys'), [
          ...LEADING_EDIT_KEYS.map((key) => dockKey(key, editWidth)),
          showDelete ? dockKey(BACKSPACE_KEY, editWidth) : null,
          <MobileSessionLatchKeys
            key="latches"
            modifiers={dockKeys.modifiers}
            disabled={!canSend}
            keyStyle={[styles.phoneDockKey, { width: editWidth }]}
            labelSize={fontSize}
            KeyComponent={PhoneDockKey}
            onPressIn={() => touch.arm('latch')}
            onPress={(modifier, event) =>
              touch.fire('latch', event, () => dockKeys.tapModifier(modifier))
            }
          />,
          dockKey(builtIn('arrowLeft'), editWidth),
          dockKey(builtIn('arrowRight'), editWidth),
          ...editingKeys.map((key) => dockKey(key, editWidth)),
          ...specialKeys.edit.map((key) => dockKey(key, editWidth))
        ])}
        {smartKeys ? (
          <MobileSessionSmartKeys
            keySet={smartKeys}
            disabled={!canSend}
            keyStyle={styles.phoneDockKey}
            groupStyle={styles.phoneDockSmartGroup}
            KeyComponent={PhoneDockKey}
            onPressIn={(key) => touch.arm(`smart:${key.id}`)}
            onPress={(key, event) => touch.fire(`smart:${key.id}`, event, () => sendSmartKey(key))}
          />
        ) : null}
        {section(
          t('session.terminalMoreKeys.functionKeys', 'Function keys'),
          specialKeys.function.map((key) => dockKey(key, functionWidth))
        )}
        {section(t('session.terminalMoreKeys.yourKeys', 'Your keys'), [
          ...customKeys.map((custom) => {
            const id = `custom:${custom.id}`
            return onceKey(
              id,
              undefined,
              () => void prepareAccessoryPress({ bytes: custom.bytes }).tap(),
              {
                style: (state) => [keyStyle()(state), styles.customKey, { maxWidth: '100%' }],
                onLongPress: () => {
                  if (touch.stillArmed(id)) {
                    triggerMediumImpact()
                    closeThen(() => controller.setDeleteKeyTarget(custom))
                  }
                },
                delayLongPress: 400,
                accessibilityLabel: t('session.terminalMoreKeys.sendKey', 'Send {{label}}', {
                  label: custom.label
                }),
                accessibilityHint: t(
                  'session.terminalMoreKeys.deleteKeyHint',
                  'Long press to delete this key'
                )
              },
              <Text style={[styles.keyText, styles.phoneDockCustomKeyText]} numberOfLines={1}>
                {custom.label}
              </Text>
            )
          }),
          <PhoneDockKey
            key="add"
            style={({ pressed }) => [
              styles.ghostKey,
              styles.phoneDockKey,
              pressed && styles.keyPressed
            ]}
            onPress={() => closeThen(() => controller.setShowCustomKeyModal(true))}
            accessibilityRole="button"
            accessibilityLabel={t('session.terminalMoreKeys.addCustomKey', 'Add custom key')}
          >
            <Plus size={14} color={colors.textSecondary} strokeWidth={2.2} />
            <Text style={[styles.keyText, styles.ghostKeyText]}>
              {t('session.terminalMoreKeys.add', 'Add')}
            </Text>
          </PhoneDockKey>
        ])}
        {section(null, [
          <PhoneDockAction
            key="photo"
            touch={touch}
            id="photo"
            Icon={Image}
            width={actionWidth}
            disabled={!canSend || isAttachmentBusy}
            text={
              isAttaching
                ? t('session.terminalLiveInputStatus.uploading', 'Uploading…')
                : t('session.terminalMoreKeys.photo', 'Photo')
            }
            onPress={forThisTerminal(() => void controller.attachImage('library', onCollapse))}
          />,
          <PhoneDockAction
            key="file"
            touch={touch}
            id="file"
            Icon={Paperclip}
            width={actionWidth}
            disabled={!canSend || isAttachmentBusy}
            text={t('session.terminalMoreKeys.file', 'File')}
            onPress={forThisTerminal(() => void controller.attachImage('files', onCollapse))}
          />,
          // A setting, not a place: it switches where it is and the keys stay open.
          <PhoneDockAction
            key="width"
            touch={touch}
            id="width"
            Icon={Monitor}
            width={actionWidth}
            disabled={!canSend}
            text={t('session.terminalMoreKeys.desktopWidth', 'Desktop width')}
            checked={desktopWidth}
            onPress={forThisTerminal((handle) => void controller.toggleDisplayMode(handle))}
          />
        ])}
      </ScrollView>
    </View>
  )
}
