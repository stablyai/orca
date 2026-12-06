import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  StyleSheet,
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
import { TERMINAL_ARROW_HIT_SLOP, TERMINAL_KEY_HIT_SLOP } from './terminal-dock-styles'
import { KeyCap } from './terminal-key-cap'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { cn, MotionSurface, Pressable, ScrollView, View } from '../../../ui/primitives'
import { pressFillStyle } from '../../../ui/press'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import type { AgentSmartKey } from '../../../../../src/shared/terminal/input/agent-smart-keys'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { resolveMobileTerminalTabSmartKeys } from '../../../session/tabs/mobile-terminal-tab-agent'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { MobileSessionLatchKeys } from './MobileSessionLatchKeys'
import {
  isAccessibilityClick,
  useTerminalKeyRowTouch,
  type KeyRowTouch
} from './use-terminal-key-row-touch'
import { sendAgentSmartKey } from './send-agent-smart-key'
import { MobileSessionRowCustomKeys } from './MobileSessionRowCustomKeys'
import { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { MobileTerminalPhoneDockKeys } from './MobileTerminalPhoneDockKeys'
import { MobileTerminalToolbar } from './MobileTerminalToolbar'

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
const LEADING_KEYS = [builtIn('escape'), builtIn('tab')]
const ARROW_KEYS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight'].map(builtIn)
const BACKSPACE_KEY = builtIn('backspace')
const SENT_AT_KEYDOWN: PreparedPress = { tap: async () => false, hold: () => {} }
// A compact 32 control (Paper), hit slop to the 46 row.
const KEY_CLASS = 'h-8 min-w-9 gap-1 rounded-md px-2'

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
  const colors = useUiColors()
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
  const accessoryPresses = useRef(new Map<string, PreparedPress>())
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
  // An unmounting Pressable never fires onPressOut, so a held key would outlive its row.
  useEffect(() => cancelAccessoryRepeat, [cancelAccessoryRepeat])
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
    <Pressable key={key.id} hitSlop={TERMINAL_KEY_HIT_SLOP} {...builtInPressProps(key)}>
      {({ pressed }) => (
        <KeyCap pressed={pressed} disabled={!canSend} className={KEY_CLASS}>
          <Text variant="mono" weight="medium">
            {key.label}
          </Text>
        </KeyCap>
      )}
    </Pressable>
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
        />
      </>
    )
  }
  return (
    <View
      ref={keepsKeyboard}
      className={cn(
        'h-[46px] flex-row items-center gap-2',
        variant === 'sheet' ? 'px-2' : 'mb-1 px-4'
      )}
      {...touch.rowTouchHandlers}
    >
      {/* Why: default tap handling makes the first key tap dismiss the keyboard and get swallowed (#5106). */}
      <ScrollView
        ref={scrollRef}
        className="min-w-0 flex-1"
        horizontal
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerClassName="items-center gap-2 py-[7px]"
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
        <View
          className={cn(
            'h-8 flex-row overflow-hidden rounded-md bg-fill',
            !canSend && 'opacity-50'
          )}
        >
          {ARROW_KEYS.map((key, index) => (
            <Pressable
              key={key.id}
              hitSlop={{
                ...TERMINAL_ARROW_HIT_SLOP,
                left: index === 0 ? TERMINAL_KEY_HIT_SLOP.left : 0,
                right: index === ARROW_KEYS.length - 1 ? TERMINAL_KEY_HIT_SLOP.right : 0
              }}
              {...builtInPressProps(key)}
            >
              {({ pressed }) => (
                <MotionSurface
                  className={cn(
                    'h-8 w-7 items-center justify-center',
                    index > 0 && 'border-l-separator'
                  )}
                  style={[
                    pressFillStyle(pressed, colors.fillPressed),
                    index > 0 && { borderLeftWidth: StyleSheet.hairlineWidth }
                  ]}
                >
                  <Text variant="mono" weight="medium">
                    {key.label}
                  </Text>
                </MotionSurface>
              )}
            </Pressable>
          ))}
        </View>
        {builtInKey(BACKSPACE_KEY)}
        {/* In the sheet, Paste and the user's own keys are its rows, which close it first. */}
        {variant === 'row' && canPaste && (
          <Pressable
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
            {({ pressed }) => (
              <KeyCap pressed={pressed} disabled={!canSend} className={KEY_CLASS}>
                <Icon icon={ClipboardPaste} size={16} color={colors.foreground} />
              </KeyCap>
            )}
          </Pressable>
        )}
        {variant === 'row' ? (
          <MobileSessionRowCustomKeys controller={controller} touch={touch} />
        ) : null}
      </ScrollView>
      {/* Pinned outside the scroll, so the rest of the keys are always one tap away. */}
      {variant === 'row' ? (
        <Pressable
          hitSlop={TERMINAL_KEY_HIT_SLOP}
          onPress={onMoreKeys}
          accessibilityRole="button"
          accessibilityLabel={t('session.accessoryKeys.moreKeys', 'More keys and actions')}
        >
          {({ pressed }) => (
            <KeyCap pressed={pressed} className={KEY_CLASS}>
              <Icon icon={Ellipsis} size={16} color={colors.foreground} />
            </KeyCap>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}
