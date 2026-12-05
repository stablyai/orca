import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  View,
  Text,
  ScrollView,
  Pressable,
  type HostInstance,
  type ScrollViewInstance
} from 'react-native'
import { ClipboardPaste, Ellipsis } from 'lucide-react-native'
import { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import {
  TERMINAL_ARROW_HIT_SLOP,
  TERMINAL_KEY_HIT_SLOP,
  terminalDockStylesSheet
} from './terminal-dock-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import type { AgentSmartKey } from '../../../../../src/shared/terminal/input/agent-smart-keys'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { resolveMobileTerminalTabSmartKeys } from '../../../session/tabs/mobile-terminal-tab-agent'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { MobileSessionLatchKeys } from './MobileSessionLatchKeys'
import { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'
import { sendAgentSmartKey } from './send-agent-smart-key'
import { MobileSessionRowCustomKeys } from './MobileSessionRowCustomKeys'
import { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { MobileTerminalPhoneDockKeys } from './MobileTerminalPhoneDockKeys'
import { MobileTerminalToolbar } from './MobileTerminalToolbar'
import { PlacedKey, type KeyLease } from './placed-key'
import { useBuiltInKeyPresses } from './use-built-in-key-presses'

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
const LEADING_KEYS = [builtIn('escape'), builtIn('tab')]
const ARROW_KEYS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight'].map(builtIn)
const BACKSPACE_KEY = builtIn('backspace')

/**
 * `row`: the scrolling key row above the live input on tablets, then ⋯ for the rest.
 * `phoneBar`: the installed app's toolbar pill on a phone, in the user's order, with Shortcuts
 * opening the full keys above it.
 * `sheet`: the scrolling row inside ⋯ on the phone, without its own ⋯.
 */
export type TerminalAccessoryKeysVariant = 'row' | 'phoneBar' | 'sheet'

export function MobileSessionAccessoryKeys({
  controller,
  variant,
  onMoreKeys,
  dockHeight = null,
  onCollapseDock,
  toolbar
}: {
  controller: MobileSessionController
  variant: TerminalAccessoryKeysVariant
  onMoreKeys?: () => void
  /** The phone bar's open keys under it, and their height; null while closed. */
  dockHeight?: number | null
  onCollapseDock?: () => void
  /** The phone toolbar's mic and keyboard keys, dictation status and bounds. */
  toolbar?: {
    trailing: ReactNode
    status: ReactNode
    statusShown: boolean
    width: number
    maxPadBottom: number
  }
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    canPaste,
    canSend,
    cancelAccessoryRepeat,
    prepareAccessoryPress,
    handlePaste,
    dockKeys,
    activeSessionTab,
    terminals,
    smartRailEnabled
  } = controller
  const keyboardPresses = useKeyboardButtonPresses()
  const scrollRef = useRef<ScrollViewInstance>(null)
  const moreRef = useRef<HostInstance>(null)
  const latestSmartKeys = useMemo(
    () =>
      smartRailEnabled ? resolveMobileTerminalTabSmartKeys(activeSessionTab, terminals) : null,
    [smartRailEnabled, activeSessionTab, terminals]
  )
  const touch = useTerminalKeyRowTouch({
    scrollRef,
    latest: latestSmartKeys,
    cancelAccessoryRepeat
  })
  const smartKeys = touch.shown
  const keyboardHold = useKeyboardHoldRelease(keyboardPresses, touch.disarm)
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // The row and the toolbar still end the session's repeat and pending sends as they unmount.
  // The ⋯ sheet's keys retire their own presses, so its hide keeps other keys' holds and the sends
  // it already accepted.
  const sheetInstance = variant === 'sheet'
  useEffect(
    () => (sheetInstance ? undefined : cancelAccessoryRepeat),
    [sheetInstance, cancelAccessoryRepeat]
  )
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
        return press.hold(firstRepeatDelayMs)
      }
    }
  }
  const builtInKeys = useBuiltInKeyPresses({
    phoneBar: variant === 'phoneBar',
    canSend,
    touch,
    keyboardPresses,
    keyboardHold,
    prepare: prepareBuiltInPress
  })
  const sendSmartKey = (key: AgentSmartKey) => sendAgentSmartKey(controller, key)
  // A key fires on release; ⌫ and the arrows repeat while held, each control owning its presses.
  const builtInPressProps = (key: TerminalAccessoryKey, lease: KeyLease) => ({
    ...builtInKeys.pressProps(key, lease),
    // The row's held keys stay unroled on the page; the toolbar's are buttons (see onPress).
    accessibilityRole: key.repeatable ? undefined : ('button' as const),
    accessibilityLabel: terminalAccessoryKeyAccessibilityLabel(key, t) ?? sendKeyLabel(key.label)
  })
  const builtInKey = (key: TerminalAccessoryKey) => (
    <PlacedKey key={key.id} onRetire={builtInKeys.retire}>
      {(lease) => (
        <Pressable
          style={keyStyle}
          hitSlop={TERMINAL_KEY_HIT_SLOP}
          {...builtInPressProps(key, lease)}
        >
          <Text style={styles.keyText}>{key.label}</Text>
        </Pressable>
      )}
    </PlacedKey>
  )
  if (variant === 'phoneBar') {
    const expanded = dockHeight !== null
    return (
      <>
        {/* Mounted only while open, above the toolbar, so assistive tech reads it before the pill. */}
        {expanded ? (
          <MobileTerminalPhoneDockKeys
            controller={controller}
            height={dockHeight}
            smartKeys={latestSmartKeys}
            preparePress={prepareBuiltInPress}
            keyboardPresses={keyboardPresses}
            keyboardHold={keyboardHold}
            sendSmartKey={sendSmartKey}
            moreRef={moreRef}
            onCollapse={onCollapseDock ?? (() => {})}
          />
        ) : null}
        <MobileTerminalToolbar
          controller={controller}
          touch={touch}
          scrollRef={scrollRef}
          pressProps={builtInPressProps}
          retireKey={builtInKeys.retire}
          shortcutsOpen={expanded}
          onShortcuts={onMoreKeys ?? (() => {})}
          trailing={toolbar?.trailing}
          status={toolbar?.status}
          statusShown={toolbar?.statusShown ?? false}
          width={toolbar?.width ?? 0}
          maxPadBottom={toolbar?.maxPadBottom ?? 0}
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
            <PlacedKey key={key.id} onRetire={builtInKeys.retire}>
              {(lease) => (
                <Pressable
                  style={({ pressed }) => [
                    styles.arrowKey,
                    index > 0 && styles.arrowKeyDivided,
                    pressed && styles.arrowKeyPressed
                  ]}
                  hitSlop={{
                    ...TERMINAL_ARROW_HIT_SLOP,
                    left: index === 0 ? TERMINAL_KEY_HIT_SLOP.left : 0,
                    right: index === ARROW_KEYS.length - 1 ? TERMINAL_KEY_HIT_SLOP.right : 0
                  }}
                  {...builtInPressProps(key, lease)}
                >
                  <Text style={styles.keyText}>{key.label}</Text>
                </Pressable>
              )}
            </PlacedKey>
          ))}
        </View>
        {builtInKey(BACKSPACE_KEY)}
        {/* In the sheet, Paste and the user's own keys are its rows, which close it first. */}
        {variant === 'row' && canPaste && (
          <Pressable
            style={keyStyle}
            disabled={!canSend}
            hitSlop={TERMINAL_KEY_HIT_SLOP}
            onPressIn={() => touch.arm('paste')}
            onPress={(event) => touch.fire('paste', event, () => void handlePaste())}
            accessibilityRole="button"
            accessibilityLabel={t(
              'session.accessoryKeys.pasteFromClipboard',
              'Paste from clipboard'
            )}
          >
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
          hitSlop={TERMINAL_KEY_HIT_SLOP}
          onPress={onMoreKeys}
          accessibilityRole="button"
          accessibilityLabel={t('session.accessoryKeys.moreKeys', 'More keys and actions')}
        >
          <Ellipsis size={16} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  )
}
