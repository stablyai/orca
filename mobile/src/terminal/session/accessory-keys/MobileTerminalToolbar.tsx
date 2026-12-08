import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { StyleSheet, type PressableProps, type ScrollViewInstance } from 'react-native'
import {
  Clipboard,
  Delete,
  GamepadDirectional,
  History,
  ListTree,
  type LucideIcon
} from 'lucide-react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { cn, Pressable, ScrollView, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import {
  resolveTerminalToolbarItems,
  type TerminalToolbarActionId,
  type TerminalToolbarItem,
  type TerminalToolbarModifierId
} from '../../key-input/terminal-toolbar-items'
import {
  DEFAULT_DIRECTION_PAD_PLACEMENT,
  loadTerminalDirectionPadPlacement,
  saveTerminalDirectionPadPlacement,
  type TerminalDirectionPadPlacement
} from '../../key-input/terminal-direction-pad-placement'
import type {
  AgentSmartKey,
  AgentSmartKeySet
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { MobileTerminalDirectionPad } from './MobileTerminalDirectionPad'
import { MobileTerminalHistorySheet } from './MobileTerminalHistorySheet'
import {
  isActiveTerminalBracketedPaste,
  sendTerminalHistoryText
} from './send-terminal-history-text'
import { KeyCap, type KeyCapTone } from './terminal-key-cap'
import { TOOLBAR_LEADING_OFFSET } from './terminal-toolbar-styles'
import { agentKeysWidth, toolbarFillKeyIds, toolbarItemsWidth } from './terminal-toolbar-fill-keys'
import type { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))

const ACTION_ICONS: Record<TerminalToolbarActionId, LucideIcon> = {
  dpad: GamepadDirectional,
  shortcuts: ListTree,
  paste: Clipboard,
  history: History
}
const MODIFIER_LABELS: Record<TerminalToolbarModifierId, string> = { ctrl: 'Ctrl', alt: 'Alt' }

/**
 * The phone terminal's one control: a pill of keys and actions in the user's order, with the mic and
 * keyboard pinned at its end. Typing goes straight into the terminal; there is no visible field.
 */
export function MobileTerminalToolbar({
  controller,
  touch,
  scrollRef,
  pressProps,
  shortcutsOpen,
  onShortcuts,
  trailing,
  status,
  statusShown,
  width,
  maxPadBottom,
  smartKeys,
  onSmartKey
}: {
  controller: MobileSessionController
  touch: ReturnType<typeof useTerminalKeyRowTouch>
  scrollRef: RefObject<ScrollViewInstance | null>
  /** A built-in key's press handling: fires on release, ⌫ and arrows repeat while held. */
  pressProps: (key: TerminalAccessoryKey) => PressableProps
  shortcutsOpen: boolean
  onShortcuts: () => void
  /** The mic and keyboard keys. */
  trailing: ReactNode
  /** Dictation or upload status, shown over the items while `statusShown`. */
  status: ReactNode
  statusShown: boolean
  /** The dock's width, for the D-pad's bounds. */
  width: number
  /** How far above the toolbar the D-pad may float. */
  maxPadBottom: number
  /** The running agent's keys for its current state, after the user's items. */
  smartKeys: AgentSmartKeySet | null
  onSmartKey: (key: AgentSmartKey) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const {
    canPaste,
    canSend,
    customKeys,
    dockKeys,
    handlePaste,
    handleAccessoryKey,
    setDeleteKeyTarget,
    toolbarItemIds
  } = controller
  const [padOpen, setPadOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [padAnchor, setPadAnchor] = useState<number | null>(null)
  // The room the items have, so spare room can take a few more keys.
  const [viewportWidth, setViewportWidth] = useState(0)
  const [placement, setPlacement] = useState<TerminalDirectionPadPlacement>(
    DEFAULT_DIRECTION_PAD_PLACEMENT
  )
  // A drag or lock that lands before the saved placement is read is newer than it.
  const placementEditedRef = useRef(false)
  useEffect(() => {
    let stale = false
    void loadTerminalDirectionPadPlacement().then((loaded) => {
      if (!stale && !placementEditedRef.current) {
        setPlacement(loaded)
      }
    })
    return () => {
      stale = true
    }
  }, [])
  const customById = new Map(customKeys.map((key) => [key.id, key]))
  const items = resolveTerminalToolbarItems(toolbarItemIds, new Set(customById.keys()))
  const padShown = padOpen && items.some((entry) => entry.id === 'dpad')
  // Spare room before the mic: the agent's keys when they fit whole, else extra keys that do;
  // the agent's keys are always in Shortcuts.
  const room = viewportWidth - toolbarItemsWidth(items, customById)
  // Closing the pad unmounts its keys without onPressOut, so a held arrow or ⌫ stops here.
  const { cancelAccessoryRepeat } = controller
  useEffect(() => (padShown ? cancelAccessoryRepeat : undefined), [padShown, cancelAccessoryRepeat])
  const agentKeysShown = smartKeys !== null && agentKeysWidth(smartKeys, t) <= room
  const fillKeyIds = agentKeysShown
    ? []
    : toolbarFillKeyIds(room, new Set(items.map((entry) => entry.id)))
  // Same for a held fill key that a narrower toolbar drops.
  const fillKeysShown = fillKeyIds.join(',')
  useEffect(() => cancelAccessoryRepeat, [fillKeysShown, cancelAccessoryRepeat])

  // Every item is a 44 control (IconButton's plain look); a word grows it into a capsule.
  const item =
    (children: ReactNode, tone: KeyCapTone = 'clear', off = !canSend, wide = false) =>
    ({ pressed }: { pressed: boolean }) => (
      <KeyCap
        pressed={pressed}
        tone={tone}
        disabled={off}
        className={cn('h-11 min-w-11 rounded-full px-2', wide && 'max-w-34')}
      >
        {children}
      </KeyCap>
    )
  const icon = (glyph: LucideIcon, selected = false) => (
    <Icon icon={glyph} size={24} color={selected ? colors.brandText : colors.foreground} />
  )
  const label = (text: string, armed = false) => (
    <Text variant="mono" weight="medium" tone={armed ? 'onBrand' : 'foreground'} numberOfLines={1}>
      {text}
    </Text>
  )

  const action = (id: TerminalToolbarActionId) => {
    const open = (id === 'dpad' && padShown) || (id === 'shortcuts' && shortcutsOpen)
    // History pastes its entry, so it waits for a connection like Paste does.
    const off = id === 'paste' ? !canSend || !canPaste : !canSend
    const labels: Record<TerminalToolbarActionId, string> = {
      dpad: t('session.terminalToolbar.directionPad', 'D-pad'),
      shortcuts: t('session.terminalToolbar.shortcuts', 'Shortcuts'),
      paste: t('session.accessoryKeys.pasteFromClipboard', 'Paste from clipboard'),
      history: t('session.terminalToolbar.history', 'History')
    }
    const run: Record<TerminalToolbarActionId, () => void> = {
      dpad: () => setPadOpen((value) => !value),
      shortcuts: onShortcuts,
      paste: () => void handlePaste(),
      history: () => setHistoryOpen(true)
    }
    return (
      <Pressable
        key={id}
        disabled={off}
        onLayout={
          id === 'dpad'
            ? (event) =>
                setPadAnchor(
                  TOOLBAR_LEADING_OFFSET +
                    event.nativeEvent.layout.x +
                    event.nativeEvent.layout.width / 2
                )
            : undefined
        }
        onPressIn={() => touch.arm(id)}
        onPress={(event) => touch.fire(id, event, run[id])}
        accessibilityRole="button"
        accessibilityLabel={labels[id]}
        aria-expanded={id === 'dpad' || id === 'shortcuts' ? open : undefined}
      >
        {item(icon(ACTION_ICONS[id], open), open ? 'selected' : 'clear', off)}
      </Pressable>
    )
  }

  // Tap holds it for the next key, double tap locks it, long press opens the shortcuts.
  const modifier = (id: TerminalToolbarModifierId) => {
    const latch = dockKeys.modifiers[id]
    const armed = latch !== 'off'
    const touchId = `latch:${id}`
    return (
      <Pressable
        key={id}
        disabled={!canSend}
        onPressIn={() => touch.arm(touchId)}
        onPress={(event) => touch.fire(touchId, event, () => dockKeys.tapModifier(id))}
        onLongPress={() => {
          if (touch.stillArmed(touchId)) {
            triggerMediumImpact()
            onShortcuts()
          }
        }}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={
          id === 'ctrl'
            ? t('session.accessoryKeys.control', 'Control')
            : t('session.accessoryKeys.alt', 'Alt')
        }
        accessibilityState={{ selected: armed }}
        aria-valuetext={
          latch === 'locked'
            ? t('session.accessoryKeys.latchLocked', 'Locked')
            : latch === 'once'
              ? t('session.accessoryKeys.latchOnce', 'For the next key')
              : undefined
        }
        accessibilityHint={t(
          'session.terminalToolbar.modifierHint',
          'Double tap to lock. Long press for shortcuts.'
        )}
      >
        {item(
          <>
            {label(MODIFIER_LABELS[id], armed)}
            {/* A locked modifier keeps a bar under its word, so locked never rests on colour alone. */}
            {latch === 'locked' ? (
              <View className="absolute bottom-1.5 h-0.5 w-3 rounded-full bg-brand-foreground" />
            ) : null}
          </>,
          armed ? 'brand' : 'clear'
        )}
      </Pressable>
    )
  }

  const builtInKey = (id: string) => {
    const key = BUILT_IN.get(id)
    if (!key) {
      return null
    }
    return (
      <Pressable
        key={id}
        {...pressProps(key)}
        accessibilityRole="button"
        accessibilityLabel={terminalAccessoryKeyAccessibilityLabel(key, t) ?? key.label}
      >
        {item(id === 'backspace' ? icon(Delete) : label(key.label))}
      </Pressable>
    )
  }

  const customKey = (entry: Extract<TerminalToolbarItem, { kind: 'custom' }>) => {
    const key = customById.get(entry.customId)
    if (!key) {
      return null
    }
    return (
      <Pressable
        key={entry.id}
        disabled={!canSend}
        onPressIn={() => touch.arm(entry.id)}
        onPress={(event) =>
          touch.fire(entry.id, event, () => void handleAccessoryKey({ bytes: key.bytes }))
        }
        onLongPress={() => {
          if (touch.stillArmed(entry.id)) {
            triggerMediumImpact()
            setDeleteKeyTarget(key)
          }
        }}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={t('session.accessoryKeys.sendKey', 'Send {{label}}', {
          label: key.label
        })}
      >
        {item(label(key.label), 'clear', !canSend, true)}
      </Pressable>
    )
  }

  const render = (entry: TerminalToolbarItem) => {
    switch (entry.kind) {
      case 'action':
        return action(entry.id)
      case 'modifier':
        return modifier(entry.id)
      case 'key':
        return builtInKey(entry.id)
      case 'custom':
        return customKey(entry)
    }
  }

  const persistPlacement = (next: TerminalDirectionPadPlacement, settled: boolean) => {
    placementEditedRef.current = true
    setPlacement(next)
    if (settled) {
      void saveTerminalDirectionPadPlacement(next).catch(() => {})
    }
  }

  return (
    <View>
      {padShown && padAnchor !== null ? (
        <MobileTerminalDirectionPad
          placement={placement}
          anchorCenter={padAnchor}
          width={width}
          maxBottom={maxPadBottom}
          pressProps={pressProps}
          onPlacementChange={persistPlacement}
        />
      ) : null}
      <View
        ref={keepsKeyboard}
        className="mx-4 mb-2 flex-row items-center rounded-full border border-separator bg-card p-1"
        {...touch.rowTouchHandlers}
      >
        <View className="h-11 min-w-0 flex-1">
          <ScrollView
            ref={scrollRef}
            horizontal
            onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
            className={cn(statusShown && 'opacity-0')}
            pointerEvents={statusShown ? 'none' : 'auto'}
            showsHorizontalScrollIndicator={false}
            // Items that fit spread across the pill, so no hole opens before the mic on a wide phone.
            contentContainerClassName="grow items-center justify-between"
            // Why: default tap handling makes the first key tap dismiss the keyboard and get swallowed (#5106).
            keyboardShouldPersistTaps="always"
            onScroll={touch.onScroll}
            scrollEventThrottle={16}
          >
            {items.map(render)}
            {smartKeys && agentKeysShown ? (
              <>
                <View
                  className="mx-1 h-5 bg-separator"
                  style={{ width: StyleSheet.hairlineWidth }}
                />
                <MobileSessionSmartKeys
                  keySet={smartKeys}
                  disabled={!canSend}
                  variant="toolbar"
                  onPressIn={(key) => touch.arm(`smart:${key.id}`)}
                  onPress={(key, event) =>
                    touch.fire(`smart:${key.id}`, event, () => onSmartKey(key))
                  }
                />
              </>
            ) : (
              fillKeyIds.map(builtInKey)
            )}
          </ScrollView>
          {/* Dictation or an upload covers the items in place, so the pill never changes size. */}
          {statusShown ? (
            <View className="absolute inset-0 justify-center" pointerEvents="box-none">
              {status}
            </View>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center">{trailing}</View>
      </View>
      <MobileTerminalHistorySheet
        visible={historyOpen}
        activeHandle={controller.activeHandle}
        canSend={canSend}
        isBracketedPaste={() => isActiveTerminalBracketedPaste(controller)}
        onClose={() => setHistoryOpen(false)}
        onSend={(text, options) => sendTerminalHistoryText(controller, text, options)}
      />
    </View>
  )
}
