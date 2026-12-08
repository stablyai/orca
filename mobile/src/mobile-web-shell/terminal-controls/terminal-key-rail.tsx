import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  Keyboard,
  ChevronDown,
  Ellipsis,
  Monitor,
  Smartphone,
  ChevronsRight
} from 'lucide-react-native'
import { hasTerminalDirectionPadSpace } from '../../layout/side-rail-strip'
import { useSideRailStrip, useSideRailDirectionPadAvailable } from '../../layout/side-rail'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel
} from '../../terminal/key-input/terminal-key-definitions'
import {
  createTerminalAccessoryRepeatController,
  TERMINAL_ACCESSORY_REPEAT_DELAY_MS,
  TERMINAL_ACCESSORY_REPEAT_INTERVAL_MS
} from '../../terminal/key-input/terminal-accessory-repeat'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, ScrollView, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { TerminalDirectionPad, type TerminalDirectionPadHandle } from './terminal-direction-pad'
import type {
  BridgeTerminalToolbar,
  BridgeTerminalKeyId,
  BridgeTerminalKeyRail
} from '../bridge/native-capabilities/bridge-terminal-key'

// The pad's inset from the strip's edges.
const PAD_INSET = 8

const ARROW_IDS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight'] as const
// The same rows the page's key bar shows, so the rail is that bar stood on end.
const SHELL_ROW: readonly BridgeTerminalKeyId[] = [
  'escape',
  'ctrl',
  'tab',
  'alt',
  'shift',
  ...['/', '|', '~', '-', ':'].map((character) => `char:${character}` as const)
]
const AGENT_ROW: readonly BridgeTerminalKeyId[] = [
  'escape',
  'shiftTab',
  'enter',
  'ctrlC',
  'ctrl',
  ...['/', '@', '!'].map((character) => `char:${character}` as const)
]

/** Every key remains reachable by scrolling, regardless of the strip's height. */
export function terminalKeyRailKeys(
  height: number,
  toolbar?: BridgeTerminalToolbar
): BridgeTerminalKeyRail {
  if (height <= 0 || !toolbar) {
    return []
  }
  return [
    'toggleKeyboard',
    'toggleDisplayMode',
    // Only older pages still have a composer to switch to.
    ...(toolbar.canCompose ? (['toggleInputMode'] as const) : []),
    ...(toolbar.runsAgent ? AGENT_ROW : SHELL_ROW),
    ...ARROW_IDS,
    'moreKeys'
  ]
}

type RailKey = {
  id: BridgeTerminalKeyId
  label: string
  accessibilityLabel: string
  repeatable?: boolean
  disabled?: boolean
  active?: boolean
  held?: boolean
}

/**
 * The page's terminal keys stood on end in a side inset strip, for a window that has one: the
 * iPhone Duo's status column leaves the rest of its strip empty. Each press goes to the page, which
 * sends it as its own key bar would; arrows repeat while held, as there.
 */
export function TerminalKeyRail({
  keys,
  onKey,
  toolbar,
  inputOwner
}: {
  keys: BridgeTerminalKeyRail
  onKey: (key: BridgeTerminalKeyId) => boolean
  toolbar?: BridgeTerminalToolbar
  inputOwner?: string | null
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const keyInk = (key: { active?: boolean; disabled?: boolean }) =>
    key.disabled
      ? colors.faintForeground
      : key.active
        ? colors.primaryForeground
        : colors.mutedForeground
  const [repeat] = useState(() => createTerminalAccessoryRepeatController<BridgeTerminalKeyId>())
  const padRef = useRef<TerminalDirectionPadHandle | null>(null)
  const strip = useSideRailStrip()
  const padAvailable = useSideRailDirectionPadAvailable()
  const pinPad = hasTerminalDirectionPadSpace(strip)
  const showPad =
    strip !== null && padAvailable && toolbar !== undefined && toolbar.directionPadEnabled !== false
  const gesture = useRef({ x: 0, y: 0, cancelled: false, repeated: false })
  const cancelGesture = useCallback(() => {
    gesture.current.cancelled = true
    repeat.cancel()
    padRef.current?.cancel()
  }, [repeat])
  useLayoutEffect(cancelGesture, [cancelGesture, inputOwner])
  useEffect(() => cancelGesture, [cancelGesture, keys, showPad, pinPad])
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        cancelGesture()
      }
    })
    return () => subscription.remove()
  }, [cancelGesture])
  const send = (key: BridgeTerminalKeyId) => Promise.resolve(onKey(key))
  const canSend = toolbar?.canSend ?? false
  const sendKeyLabel = (label: string) =>
    t('session.accessoryKeys.sendKey', 'Send {{label}}', { label })
  const railKey = (id: BridgeTerminalKeyId): RailKey | null => {
    if (id === 'toggleKeyboard') {
      return {
        id,
        label: '',
        accessibilityLabel: toolbar?.keyboardVisible
          ? t('session.accessoryKeys.dismissKeyboard', 'Dismiss keyboard')
          : t('session.accessoryKeys.showKeyboard', 'Show keyboard'),
        disabled:
          !toolbar?.keyboardVisible &&
          !(toolbar?.liveInputEnabled ? toolbar.canSend : toolbar?.canCompose)
      }
    }
    if (id === 'toggleDisplayMode') {
      return {
        id,
        label: '',
        accessibilityLabel: toolbar?.phoneDisplayMode
          ? t('session.terminalMoreKeys.desktopWidth', 'Desktop width')
          : t('session.terminalMoreKeys.phoneWidth', 'Phone width'),
        disabled: !canSend
      }
    }
    if (id === 'toggleInputMode') {
      return {
        id,
        label: '',
        accessibilityLabel: toolbar?.liveInputEnabled
          ? t(
              'session.accessoryKeys.keysModeLabel',
              'Keys mode: typing goes straight to the terminal. Switch to Message mode'
            )
          : t(
              'session.accessoryKeys.messageModeLabel',
              'Message mode: write, then send. Switch to Keys mode'
            ),
        disabled: !toolbar?.canCompose,
        active: toolbar?.liveInputEnabled
      }
    }
    if (id === 'moreKeys') {
      return {
        id,
        label: '',
        accessibilityLabel: t('session.accessoryKeys.moreKeys', 'More keys and actions')
      }
    }
    if (id === 'ctrl' || id === 'alt' || id === 'shift') {
      const latch = toolbar?.modifiers[id] ?? 'off'
      return {
        id,
        label: id === 'ctrl' ? 'Ctrl' : id === 'alt' ? 'Alt' : 'Shift',
        accessibilityLabel:
          id === 'ctrl'
            ? t('session.accessoryKeys.control', 'Control')
            : id === 'alt'
              ? t('session.accessoryKeys.alt', 'Alt')
              : t('session.accessoryKeys.shift', 'Shift'),
        disabled: !canSend,
        held: latch === 'once',
        active: latch === 'locked'
      }
    }
    if (id.startsWith('char:')) {
      const character = id.slice('char:'.length)
      return {
        id,
        label: character,
        accessibilityLabel: t('session.accessoryKeys.typeCharacter', 'Type {{character}}', {
          character
        }),
        disabled: !canSend
      }
    }
    if (id === 'ctrlC') {
      return {
        id,
        label: t('mobileWebShell.terminalKeyRail.ctrlC', 'Ctrl+C'),
        accessibilityLabel: t('session.accessoryKeys.interrupt', 'Interrupt terminal'),
        disabled: !canSend
      }
    }
    const definition = TERMINAL_ACCESSORY_KEY_DEFINITIONS.find((key) => key.id === id)
    return definition
      ? {
          id,
          label: definition.label,
          accessibilityLabel:
            terminalAccessoryKeyAccessibilityLabel(definition, t) ?? sendKeyLabel(definition.label),
          repeatable: definition.repeatable,
          disabled: !canSend
        }
      : null
  }
  // The pad sends the arrows while it shows, so the column lists them only without it.
  const renderedKeys = keys.flatMap((id) => {
    if (showPad && ARROW_IDS.some((arrow) => arrow === id)) {
      return []
    }
    const key = railKey(id)
    return key ? [key] : []
  })
  const pad =
    showPad && strip && toolbar ? (
      <TerminalDirectionPad
        ref={padRef}
        enabled={toolbar.canSend}
        width={Math.min(68, strip.width - PAD_INSET * 2)}
        onKey={onKey}
        onInteractionStart={cancelGesture}
      />
    ) : null
  return (
    <View className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerClassName="items-stretch gap-1 px-2 py-1"
        keyboardShouldPersistTaps="always"
        keyboardDismissMode="none"
        onScrollBeginDrag={cancelGesture}
        onTouchCancel={cancelGesture}
        onTouchMove={(event) => {
          const { pageX, pageY } = event.nativeEvent
          if (
            !gesture.current.cancelled &&
            Math.hypot(pageX - gesture.current.x, pageY - gesture.current.y) > 8
          ) {
            cancelGesture()
          }
        }}
      >
        {!pinPad && pad}
        {renderedKeys.map((key) => (
          <Pressable
            key={key.id}
            disabled={key.disabled}
            onPressIn={(event) => {
              repeat.cancel()
              padRef.current?.cancel()
              gesture.current = {
                x: event.nativeEvent.pageX,
                y: event.nativeEvent.pageY,
                cancelled: false,
                repeated: false
              }
            }}
            delayLongPress={TERMINAL_ACCESSORY_REPEAT_DELAY_MS}
            onLongPress={
              key.repeatable
                ? () => {
                    if (!gesture.current.cancelled) {
                      gesture.current.repeated = true
                      repeat.start(key.id, send, TERMINAL_ACCESSORY_REPEAT_INTERVAL_MS)
                    }
                  }
                : undefined
            }
            onPressOut={() => {
              if (key.repeatable) {
                repeat.stop()
              }
            }}
            onPress={() => {
              if (!gesture.current.cancelled && !gesture.current.repeated) {
                onKey(key.id)
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={key.accessibilityLabel}
            accessibilityState={
              key.id === 'ctrl' || key.id === 'alt' || key.id === 'shift'
                ? { selected: Boolean(key.held || key.active) }
                : undefined
            }
          >
            {({ pressed }) => (
              <MotionSurface
                className={cn(
                  'h-10 items-center justify-center rounded-md px-1',
                  key.held && 'border border-foreground'
                )}
                style={
                  key.active
                    ? pressFillStyle(pressed, colors.primary, colors.primary)
                    : pressFillStyle(pressed, colors.fillPressed, colors.fill)
                }
              >
                {key.id === 'toggleKeyboard' ? (
                  <View className="items-center">
                    <Icon icon={Keyboard} size={16} color={keyInk(key)} />
                    {toolbar?.keyboardVisible && (
                      <Icon icon={ChevronDown} size={16} color={keyInk(key)} />
                    )}
                  </View>
                ) : key.id === 'toggleDisplayMode' ? (
                  <Icon
                    icon={toolbar?.phoneDisplayMode ? Monitor : Smartphone}
                    size={16}
                    color={keyInk(key)}
                  />
                ) : key.id === 'toggleInputMode' ? (
                  <Icon icon={ChevronsRight} size={16} color={keyInk(key)} />
                ) : key.id === 'moreKeys' ? (
                  <Icon icon={Ellipsis} size={20} color={keyInk(key)} />
                ) : (
                  <Text
                    variant="mono"
                    tone={key.disabled ? 'faint' : key.active ? 'onPrimary' : 'muted'}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                  >
                    {key.label}
                  </Text>
                )}
              </MotionSurface>
            )}
          </Pressable>
        ))}
      </ScrollView>
      {pinPad && pad}
    </View>
  )
}
