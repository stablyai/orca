import { useEffect, useMemo, useRef } from 'react'
import {
  View,
  Text,
  ScrollView,
  Pressable,
  type HostInstance,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ClipboardPaste, Delete, Ellipsis } from 'lucide-react-native'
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
import { hasStickyModifier } from '../../key-input/terminal-sticky-modifiers'
import { useTerminalKeyRowTouch, type KeyRowTouch } from './use-terminal-key-row-touch'
import { usePhoneBarDeleteFit } from './phone-bar-delete-fit'
import { sendAgentSmartKey } from './send-agent-smart-key'
import { MobileSessionRowCustomKeys } from './MobileSessionRowCustomKeys'
import { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { MobileTerminalPhoneDockKeys } from './MobileTerminalPhoneDockKeys'
import { PlacedKey, type KeyLease } from './placed-key'
import { useBuiltInKeyPresses } from './use-built-in-key-presses'

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
const LEADING_KEYS = [builtIn('escape'), builtIn('tab')]
const ARROW_KEYS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight'].map(builtIn)
const BACKSPACE_KEY = builtIn('backspace')
const PHONE_BAR_ARROWS = [builtIn('arrowUp'), builtIn('arrowDown')]
const ENTER_KEY = builtIn('enter')

/**
 * `row`: the scrolling key row above the live input on tablets, then ⋯ for the rest.
 * `phoneBar`: the installed app's fixed bar on a phone, Paste ↑ ↓ ⌫ Enter More, each a full-size
 * target; ⌫ moves to the keys More opens when the six don't fit.
 * `sheet`: the scrolling row inside ⋯ on the phone, without its own ⋯.
 */
export type TerminalAccessoryKeysVariant = 'row' | 'phoneBar' | 'sheet'

export function MobileSessionAccessoryKeys({
  controller,
  variant,
  onMoreKeys,
  dockHeight = null,
  onCollapseDock
}: {
  controller: MobileSessionController
  variant: TerminalAccessoryKeysVariant
  onMoreKeys?: () => void
  /** The phone bar's open keys under it, and their height; null while closed. */
  dockHeight?: number | null
  onCollapseDock?: () => void
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    canPaste,
    canSend,
    stopAccessoryRepeat,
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
  const keyboardHold = useKeyboardHoldRelease(stopAccessoryRepeat, keyboardPresses, touch.disarm)
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const deleteFit = usePhoneBarDeleteFit(cancelAccessoryRepeat, keyboardHold.drop)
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
        return press.hold(firstRepeatDelayMs)
      }
    }
  }
  const sendSmartKey = (key: AgentSmartKey) => sendAgentSmartKey(controller, key)
  const keyPresses = useBuiltInKeyPresses({
    phoneBar: variant === 'phoneBar',
    canSend,
    touch,
    keyboardPresses,
    keyboardHold,
    prepare: prepareBuiltInPress
  })
  const retireKey = keyPresses.retire
  const builtInPressProps = (
    key: TerminalAccessoryKey,
    keyTouch: KeyRowTouch = touch,
    lease: KeyLease | null = null
  ) => ({
    ...keyPresses.pressProps(key, keyTouch, lease),
    // The row's held keys stay unroled on the page; the phone bar's are buttons (see onPress).
    accessibilityRole: key.repeatable ? undefined : ('button' as const),
    accessibilityLabel: terminalAccessoryKeyAccessibilityLabel(key, t) ?? sendKeyLabel(key.label)
  })
  // A control for one of the bar's or row's own keys, retired exactly when it leaves.
  const placedKey = (key: TerminalAccessoryKey, control: (lease: KeyLease) => React.ReactNode) => (
    <PlacedKey key={key.id} id={key.id} onRetire={retireKey}>
      {control}
    </PlacedKey>
  )
  const builtInKey = (key: TerminalAccessoryKey) =>
    placedKey(key, (lease) => (
      <Pressable
        style={keyStyle}
        hitSlop={TERMINAL_KEY_HIT_SLOP}
        {...builtInPressProps(key, touch, lease)}
      >
        <Text style={styles.keyText}>{key.label}</Text>
      </Pressable>
    ))
  if (variant === 'phoneBar') {
    const { showDelete } = deleteFit
    // Press and disabled feedback go last, so no key's own look can hide them.
    const barKeyStyle =
      (look: StyleProp<ViewStyle>, off = !canSend) =>
      ({ pressed }: { pressed: boolean }) => [
        styles.key,
        styles.phoneBarKey,
        look,
        pressed && styles.keyPressed,
        off && styles.disabled
      ]
    const heldKey = (key: TerminalAccessoryKey) =>
      placedKey(key, (lease) => (
        <Pressable
          style={barKeyStyle(undefined)}
          {...builtInPressProps(key, touch, lease)}
          // A button on the page too, so Space presses it and assistive tech names it one.
          accessibilityRole="button"
        >
          {/* ⌫ in 13 pt type is a speck on a phone; the key's label already names it Backspace. */}
          {key === BACKSPACE_KEY ? (
            <Delete size={21} color={colors.textPrimary} strokeWidth={2} />
          ) : (
            <Text style={styles.keyText}>{key.label}</Text>
          )}
        </Pressable>
      ))
    const expanded = dockHeight !== null
    const bar = (
      <View
        ref={keepsKeyboard}
        style={[styles.keyRow, styles.phoneBar]}
        onLayout={deleteFit.onBarLayout}
        {...touch.rowTouchHandlers}
      >
        {/* Enter at its full width, unseen and unread, to tell whether ⌫ fits beside it. */}
        <Text
          style={[styles.phoneBarLabel, styles.phoneBarMeasure]}
          numberOfLines={1}
          onLayout={deleteFit.onEnterLayout}
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {ENTER_KEY.label}
        </Text>
        {/* The slot stays with nothing to paste; the clipboard's has-content check dims it, never a read. */}
        <Pressable
          style={barKeyStyle(undefined, !canSend || !canPaste)}
          disabled={!canSend || !canPaste}
          onPressIn={() => touch.arm('paste')}
          onPress={(event) => touch.fire('paste', event, () => void handlePaste())}
          accessibilityRole="button"
          accessibilityLabel={t('session.accessoryKeys.pasteFromClipboard', 'Paste from clipboard')}
          accessibilityState={{ disabled: !canSend || !canPaste }}
        >
          <ClipboardPaste size={20} color={colors.textPrimary} strokeWidth={2} />
        </Pressable>
        {PHONE_BAR_ARROWS.map(heldKey)}
        {showDelete ? heldKey(BACKSPACE_KEY) : null}
        {placedKey(ENTER_KEY, (lease) => (
          <Pressable
            style={barKeyStyle(styles.phoneBarWord)}
            {...builtInPressProps(ENTER_KEY, touch, lease)}
          >
            {/* At a large text size, the word shrinks to fit its key. */}
            <Text
              style={styles.phoneBarLabel}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.5}
            >
              {ENTER_KEY.label}
            </Text>
          </Pressable>
        ))}
        {/* More keeps a faint outline to stand apart; a Ctrl or Alt held from the open keys makes
            it solid until the next key uses it, and it's filled while they're open. */}
        <Pressable
          ref={moreRef}
          style={barKeyStyle(
            [
              styles.keyLatch,
              styles.phoneBarMore,
              expanded && styles.phoneBarMoreOpen,
              hasStickyModifier(dockKeys.modifiers) && styles.keyLatched
            ],
            false
          )}
          onPress={onMoreKeys}
          accessibilityRole="button"
          accessibilityLabel={t('session.accessoryKeys.moreKeys', 'More keys and actions')}
          aria-expanded={expanded}
        >
          <Ellipsis size={20} color={colors.textPrimary} strokeWidth={2.2} />
        </Pressable>
      </View>
    )
    return (
      <>
        {bar}
        {/* Mounted only while open, right after the bar so assistive tech reads it next. */}
        {expanded ? (
          <MobileTerminalPhoneDockKeys
            controller={controller}
            height={dockHeight}
            showDelete={!showDelete}
            smartKeys={latestSmartKeys}
            pressProps={builtInPressProps}
            onRetireKey={retireKey}
            preparePress={prepareBuiltInPress}
            keyboardPresses={keyboardPresses}
            keyboardHold={keyboardHold}
            sendSmartKey={sendSmartKey}
            moreRef={moreRef}
            onCollapse={onCollapseDock ?? (() => {})}
          />
        ) : null}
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
          {ARROW_KEYS.map((key, index) =>
            placedKey(key, (lease) => (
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
                {...builtInPressProps(key, touch, lease)}
              >
                <Text style={styles.keyText}>{key.label}</Text>
              </Pressable>
            ))
          )}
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
