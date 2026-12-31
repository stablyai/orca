import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  View,
  Text,
  ScrollView,
  Pressable,
  type GestureResponderEvent,
  type HostInstance,
  type ScrollViewInstance
} from 'react-native'
import { ClipboardPaste, Ellipsis } from 'lucide-react-native'
import { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'
import { TERMINAL_ACCESSORY_REPEAT_DELAY_MS } from '../../key-input/terminal-accessory-repeat'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import { TERMINAL_KEY_REACH, terminalDockStylesSheet } from './terminal-dock-styles'
import { RAIL_PANEL_MAX_WIDTH } from './terminal-rail-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import type { AgentSmartKey } from '#shared/terminal/input/agent-smart-keys'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { resolveMobileTerminalTabSmartKeys } from '../../../session/tabs/mobile-terminal-tab-agent'
import { KeyReach } from './KeyReach'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { MobileSessionLatchKeys } from './MobileSessionLatchKeys'
import {
  isAccessibilityClick,
  useTerminalKeyRowTouch,
  type KeyRowTouch
} from './use-terminal-key-row-touch'
import { sendAgentSmartKey } from './send-agent-smart-key'
import {
  MobileSessionRowCustomKeys,
  type MobileSessionRowCustomKeysController
} from './MobileSessionRowCustomKeys'
import { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { PhoneDockPanelSlide } from './PhoneDockPanelSlide'
import {
  MobileTerminalPhoneDockKeys,
  type MobileTerminalPhoneDockKeysController
} from './MobileTerminalPhoneDockKeys'
import {
  MobileTerminalToolbar,
  type MobileTerminalToolbarController
} from './MobileTerminalToolbar'

type PreparedPress = ReturnType<MobileSessionGroups['accessorySelection']['prepareAccessoryPress']>

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
const LEADING_KEYS = [builtIn('escape'), builtIn('tab')]
const ARROW_KEYS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight'].map(builtIn)
const BACKSPACE_KEY = builtIn('backspace')
const SENT_AT_KEYDOWN: PreparedPress = { tap: async () => false, hold: () => {} }

/**
 * `row`: the scrolling key row above the live input on tablets, then ⋯ for the rest.
 * `phoneBar`: the installed app's toolbar pill on a phone, in the user's order, with Shortcuts
 * opening the full keys above it.
 * `sheet`: the scrolling row inside ⋯ on the phone, without its own ⋯.
 */
type TerminalAccessoryKeysVariant = 'row' | 'phoneBar' | 'sheet'

export type MobileSessionAccessoryKeysController = Pick<
  MobileSessionGroups,
  | 'terminalState'
  | 'keyPreferences'
  | 'selection'
  | 'liveInput'
  | 'accessorySelection'
  | 'attachments'
  | 'dockKeys'
> &
  MobileTerminalPhoneDockKeysController &
  MobileTerminalToolbarController &
  MobileSessionRowCustomKeysController

export function MobileSessionAccessoryKeys({
  controller,
  variant,
  onMoreKeys,
  dockHeight = null,
  onCollapseDock,
  toolbar
}: {
  controller: MobileSessionAccessoryKeysController
  variant: TerminalAccessoryKeysVariant
  onMoreKeys?: () => void
  /** The phone bar's open keys under it, and their height; null while closed. */
  dockHeight?: number | null
  onCollapseDock?: () => void
  /** The toolbar's mic and keyboard keys, dictation status and bounds. */
  toolbar?: {
    trailing: ReactNode
    status: ReactNode
    statusShown: boolean
    width: number
    maxPadBottom: number
    /** The pill stands in the iPhone Duo's side strip. */
    rail: boolean
    /** There the open keys keep to the strip's side, on this ground. */
    panel?: { side: 'left' | 'right'; ground: string }
  }
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { canPaste, terminals } = controller.terminalState
  const { canSend } = controller.liveInput
  const { stopAccessoryRepeat, cancelAccessoryRepeat, prepareAccessoryPress } =
    controller.accessorySelection
  const { handlePaste } = controller.attachments
  const { dockKeys } = controller
  const { activeSessionTab } = controller.selection
  const { smartRailEnabled } = controller.keyPreferences
  const accessoryPresses = useRef(new Map<string, PreparedPress>())
  const keyboardPresses = useKeyboardButtonPresses()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const moreRef = useRef<HostInstance>(null)
  const latestSmartKeys = useMemo(
    () =>
      smartRailEnabled ? resolveMobileTerminalTabSmartKeys(activeSessionTab, terminals) : null,
    [smartRailEnabled, activeSessionTab, terminals]
  )
  const rail = toolbar?.rail ?? false
  const panel = toolbar?.panel
  const touch = useTerminalKeyRowTouch({
    scrollRef,
    latest: latestSmartKeys,
    cancelAccessoryRepeat,
    vertical: rail
  })
  const smartKeys = touch.shown
  const keyboardHold = useKeyboardHoldRelease(stopAccessoryRepeat, keyboardPresses, touch.disarm)
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // An unmounting Pressable never fires onPressOut, so a held key would outlive its row.
  useEffect(() => cancelAccessoryRepeat, [cancelAccessoryRepeat])
  const keyStyle = ({ pressed }: { pressed: boolean }) => [
    styles.key,
    pressed && styles.keyPressed,
    !canSend && styles.disabled
  ]
  const sendKeyLabel = (label: string) =>
    t('session.accessoryKeys.sendKey', 'Send {{label}}', { label })
  // Held Shift, Ctrl or Alt turn a key into its combo and are used up when it sends; keys that take none send as they are.
  const prepareBuiltInPress = (key: TerminalAccessoryKey): PreparedPress => {
    const chord = dockKeys.chordInput(key.id)
    const press = prepareAccessoryPress(chord ?? createTerminalLiveAccessoryInput(key))
    const takeChord = () => {
      if (chord) {
        dockKeys.takeModifiers()
      }
    }
    return {
      tap: () => {
        takeChord()
        return press.tap()
      },
      hold: (firstRepeatDelayMs) => {
        takeChord()
        press.hold(firstRepeatDelayMs)
      }
    }
  }
  const sendSmartKey = (key: AgentSmartKey) => sendAgentSmartKey(controller, key)
  // A key fires on release; ⌫ and the arrows repeat while held. The open keys pass their own touch.
  const builtInPressProps = (key: TerminalAccessoryKey, keyTouch: KeyRowTouch = touch) => ({
    disabled: !canSend,
    onPressIn: (event: GestureResponderEvent) => {
      keyTouch.arm(key.id)
      if (!key.repeatable) {
        return
      }
      const prepared = prepareBuiltInPress(key)
      accessoryPresses.current.set(key.id, prepared)
      keyboardHold.pressIn(key.id, event, () => accessoryPresses.current.delete(key.id))
      if (event.type === 'keydown') {
        if (variant === 'phoneBar') {
          keyboardPresses.start(key.id)
        }
        prepared.hold(TERMINAL_ACCESSORY_REPEAT_DELAY_MS)
      }
    },
    onPressOut: (event: GestureResponderEvent) => {
      if (key.repeatable) {
        keyboardHold.end(key.id, event)
      }
    },
    onPress: (event: GestureResponderEvent) => {
      // Accessibility clicks have no touch-down to prepare a sender. A phone bar key's keyboard press
      // sent at keydown, and its <button>'s clicks must not send again.
      const prepared = keyboardPresses.isActive(key.id)
        ? SENT_AT_KEYDOWN
        : (key.repeatable &&
            !isAccessibilityClick(event) &&
            accessoryPresses.current.get(key.id)) ||
          prepareBuiltInPress(key)
      accessoryPresses.current.delete(key.id)
      keyTouch.fire(key.id, event, () => void prepared.tap())
    },
    onLongPress: key.repeatable
      ? () => {
          if (keyTouch.stillArmed(key.id)) {
            keyboardHold.claim()
            accessoryPresses.current.get(key.id)?.hold()
          }
        }
      : undefined,
    delayLongPress: TERMINAL_ACCESSORY_REPEAT_DELAY_MS,
    // The row's held keys stay unroled on the page; the phone bar's are buttons (see onPress).
    accessibilityRole: key.repeatable ? undefined : ('button' as const),
    accessibilityLabel: terminalAccessoryKeyAccessibilityLabel(key, t) ?? sendKeyLabel(key.label)
  })
  const builtInKey = (key: TerminalAccessoryKey) => (
    <Pressable key={key.id} style={keyStyle} {...builtInPressProps(key)}>
      <KeyReach {...TERMINAL_KEY_REACH} />
      <Text style={styles.keyText}>{key.label}</Text>
    </Pressable>
  )
  if (variant === 'phoneBar') {
    const expanded = dockHeight !== null
    const panelWidth = Math.min(toolbar?.width ?? 0, RAIL_PANEL_MAX_WIDTH)
    return (
      <>
        {/* Before the toolbar, so assistive tech reads the open keys before the pill. */}
        <PhoneDockPanelSlide
          height={dockHeight}
          insets={controller.screenLayout.insets}
          beside={panel}
        >
          {(height) => (
            <MobileTerminalPhoneDockKeys
              controller={controller}
              height={height}
              width={panel && panelWidth}
              smartKeys={latestSmartKeys}
              preparePress={prepareBuiltInPress}
              keyboardPresses={keyboardPresses}
              keyboardHold={keyboardHold}
              sendSmartKey={sendSmartKey}
              moreRef={moreRef}
              onCollapse={onCollapseDock ?? (() => {})}
            />
          )}
        </PhoneDockPanelSlide>
        <MobileTerminalToolbar
          controller={controller}
          touch={touch}
          scrollRef={scrollRef}
          pressProps={(key) => builtInPressProps(key)}
          shortcutsOpen={expanded}
          onShortcuts={onMoreKeys ?? (() => {})}
          trailing={toolbar?.trailing}
          status={toolbar?.status}
          statusShown={toolbar?.statusShown ?? false}
          width={toolbar?.width ?? 0}
          maxPadBottom={toolbar?.maxPadBottom ?? 0}
          smartKeys={smartKeys}
          onSmartKey={sendSmartKey}
          rail={rail}
          onEnter={() => void prepareBuiltInPress(builtIn('enter')).tap()}
        />
      </>
    )
  }
  return (
    <View
      ref={keepsKeyboard}
      style={[styles.keyRow, variant === 'sheet' && styles.sheetKeyRow]}
      {...touch.rowTouchHandlers}
    >
      {/* Why: default tap handling makes the first key tap dismiss the keyboard and get swallowed (#5106). */}
      <ScrollView
        ref={scrollRef}
        style={styles.keyScroll}
        horizontal
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.keyScrollContent}
        keyboardShouldPersistTaps="always"
        onScroll={touch.onScroll}
        scrollEventThrottle={16}
      >
        {smartKeys ? (
          <MobileSessionSmartKeys
            keySet={smartKeys}
            disabled={!canSend}
            onPressIn={(key) => touch.arm(`smart:${key.id}`)}
            onPress={(key, event) => touch.fire(`smart:${key.id}`, event, () => sendSmartKey(key))}
          />
        ) : null}
        {LEADING_KEYS.map(builtInKey)}
        <MobileSessionLatchKeys
          modifiers={dockKeys.modifiers}
          disabled={!canSend}
          onPressIn={() => touch.arm('latch')}
          onPress={(modifier, event) =>
            touch.fire('latch', event, () => dockKeys.tapModifier(modifier))
          }
        />
        <View style={[styles.arrowCluster, !canSend && styles.disabled]}>
          {ARROW_KEYS.map((key, index) => (
            <Pressable
              key={key.id}
              style={({ pressed }) => [
                styles.arrowKey,
                index === 0 && styles.arrowKeyFirst,
                index === ARROW_KEYS.length - 1 && styles.arrowKeyLast,
                index > 0 && styles.arrowKeyDivided,
                pressed && styles.arrowKeyPressed
              ]}
              {...builtInPressProps(key)}
            >
              <KeyReach
                {...TERMINAL_KEY_REACH}
                left={index === 0 ? TERMINAL_KEY_REACH.left : 0}
                right={index === ARROW_KEYS.length - 1 ? TERMINAL_KEY_REACH.right : 0}
              />
              <Text style={styles.keyText}>{key.label}</Text>
            </Pressable>
          ))}
        </View>
        {builtInKey(BACKSPACE_KEY)}
        {/* In the sheet, Paste and the user's own keys are its rows, which close it first. */}
        {variant === 'row' && canPaste && (
          <Pressable
            style={keyStyle}
            disabled={!canSend}
            onPressIn={() => touch.arm('paste')}
            onPress={(event) => touch.fire('paste', event, () => void handlePaste())}
            accessibilityRole="button"
            accessibilityLabel={t(
              'session.accessoryKeys.pasteFromClipboard',
              'Paste from clipboard'
            )}
          >
            <KeyReach {...TERMINAL_KEY_REACH} />
            <ClipboardPaste size={15} color={colors.textPrimary} strokeWidth={2} />
          </Pressable>
        )}
        {variant === 'row' ? (
          <MobileSessionRowCustomKeys controller={controller} touch={touch} keyStyle={keyStyle} />
        ) : null}
      </ScrollView>
      {/* Pinned outside the scroll, so the rest of the keys are always one tap away. */}
      {variant === 'row' ? (
        <Pressable
          style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
          onPress={onMoreKeys}
          accessibilityRole="button"
          accessibilityLabel={t('session.accessoryKeys.moreKeys', 'More keys and actions')}
        >
          <KeyReach {...TERMINAL_KEY_REACH} />
          <Ellipsis size={16} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  )
}
