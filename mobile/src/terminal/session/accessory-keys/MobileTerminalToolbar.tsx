import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type PressableProps,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import {
  Clipboard,
  CornerDownLeft,
  Delete,
  GamepadDirectional,
  History,
  ListTree,
  type LucideIcon
} from 'lucide-react-native'
import { MotionView } from '../../../components/motion/css-transition'
import { MOTION_ROLES } from '../../../components/motion/motion-roles'
import { useFadePresence } from '../../../components/motion/use-fade-presence'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { AppColorScheme } from '../../../theme/AppColorScheme'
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
import { createTerminalLiveCustomKeyInput } from '../../live-input/terminal-live-accessory-input'
import { useDirectionPadPlacement } from './use-direction-pad-placement'
import type { AgentSmartKey, AgentSmartKeySet } from '#shared/terminal/input/agent-smart-keys'
import { MobileTerminalDirectionPad } from './MobileTerminalDirectionPad'
import { MobileTerminalHistorySheet } from './MobileTerminalHistorySheet'
import {
  isActiveTerminalBracketedPaste,
  sendTerminalHistoryText,
  type TerminalHistorySendController
} from './send-terminal-history-text'
import { KeyReach } from './KeyReach'
import { TerminalToolbarRail, railToolbarItems, useToolbarRailRoom } from './TerminalToolbarRail'
import { ToolbarAgentKeys, ToolbarCustomLabel, ToolbarLabel } from './ToolbarItemFaces'
import { RAIL_KEY_REACH, terminalRailStylesSheet } from './terminal-rail-styles'
import {
  TOOLBAR_HEIGHT,
  TOOLBAR_KEY_REACH,
  TOOLBAR_LEADING_OFFSET,
  terminalToolbarStylesSheet
} from './terminal-toolbar-styles'
import { agentKeysWidth, toolbarFillKeyIds, toolbarItemsWidth } from './terminal-toolbar-fill-keys'
import type { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))

const ACTION_ICONS: Record<TerminalToolbarActionId, LucideIcon> = {
  dpad: GamepadDirectional,
  shortcuts: ListTree,
  paste: Clipboard,
  history: History
}
const KEY_ICONS = new Map<string, LucideIcon>([
  ['backspace', Delete],
  ['enter', CornerDownLeft]
])
const MODIFIER_LABELS: Record<TerminalToolbarModifierId, string> = { ctrl: 'Ctrl', alt: 'Alt' }

export type MobileTerminalToolbarController = Pick<
  MobileSessionGroups,
  | 'tabState'
  | 'terminalState'
  | 'keyPreferences'
  | 'liveInput'
  | 'terminalSend'
  | 'accessorySelection'
  | 'attachments'
  | 'dockKeys'
> &
  TerminalHistorySendController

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
  onSmartKey,
  rail = false,
  onEnter
}: {
  controller: MobileTerminalToolbarController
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
  /** Stands the pill on end in the iPhone Duo's side strip. */
  rail?: boolean
  /** The strip's own Enter, sent as the pill's. */
  onEnter: () => void
}) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const railStyles = useThemedStyles(terminalRailStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const { canPaste } = controller.terminalState
  const { canSend } = controller.liveInput
  const { customKeys, setDeleteKeyTarget, toolbarItemIds, directionPadEnabled } =
    controller.keyPreferences
  const { dockKeys } = controller
  const { handlePaste } = controller.attachments
  const { handleAccessoryKey } = controller.terminalSend
  const [padOpen, setPadOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [padAnchor, setPadAnchor] = useState<number | null>(null)
  // The room the items have, so spare room can take a few more keys.
  const [viewportWidth, setViewportWidth] = useState(0)
  const [placement, persistPlacement] = useDirectionPadPlacement()
  const customById = new Map(customKeys.map((key) => [key.id, key]))
  const saved = resolveTerminalToolbarItems(toolbarItemIds, new Set(customById.keys()))
  const { railPad, arrowKeys, overKeyboard, railAnchor } = useToolbarRailRoom({
    rail,
    padButton: saved.some(({ id }) => id === 'dpad'),
    directionPadEnabled,
    maxPadBottom,
    width
  })
  const items = rail ? railToolbarItems(saved, { railPad, arrowKeys }) : saved
  // The open Shortcuts panel takes the pad's place, and gives it back.
  const padShown = padOpen && !shortcutsOpen && items.some((item) => item.id === 'dpad')
  const pad = useFadePresence(padShown, MOTION_ROLES.menuOpen.fromScale)
  // Spare room before the mic: the agent's keys when they fit whole, else extra keys that do;
  // the agent's keys are always in Shortcuts.
  const room = viewportWidth - toolbarItemsWidth(items, customById)
  // Closing the pad unmounts its keys without onPressOut, so a held arrow or ⌫ stops here.
  const { cancelAccessoryRepeat } = controller.accessorySelection
  useEffect(() => (padShown ? cancelAccessoryRepeat : undefined), [padShown, cancelAccessoryRepeat])
  const agentKeysShown = smartKeys !== null && (rail || agentKeysWidth(smartKeys, t) <= room)
  const fillKeyIds =
    rail || agentKeysShown ? [] : toolbarFillKeyIds(room, new Set(items.map((item) => item.id)))
  // Same for a held key that a narrower toolbar, a move to or from the strip, or a tab opening over the terminal drops.
  const fillKeysShown = fillKeyIds.join(',')
  useEffect(
    () => cancelAccessoryRepeat,
    [fillKeysShown, rail, arrowKeys, canSend, cancelAccessoryRepeat]
  )

  const itemStyle =
    (extra: StyleProp<ViewStyle> = null, off = !canSend) =>
    ({ pressed }: { pressed: boolean }) => [
      styles.item,
      rail && [railStyles.item, overKeyboard && railStyles.itemShort],
      extra,
      pressed && styles.pressed,
      off && styles.disabled
    ]
  const reach = rail ? RAIL_KEY_REACH : TOOLBAR_KEY_REACH
  const icon = (Icon: LucideIcon) => <Icon size={20} color={colors.textPrimary} strokeWidth={2} />
  const label = (text: string, armed = false) => (
    <ToolbarLabel text={text} armed={armed} rail={rail} />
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
      dpad: () => {
        setPadOpen(!padShown)
        if (shortcutsOpen) {
          onShortcuts()
        }
      },
      shortcuts: onShortcuts,
      paste: () => void handlePaste(),
      history: () => setHistoryOpen(true)
    }
    return (
      <Pressable
        key={id}
        style={itemStyle(open && styles.itemOpen, off)}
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
        <KeyReach {...reach} />
        {icon(ACTION_ICONS[id])}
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
        style={itemStyle(armed && styles.itemArmed)}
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
        <KeyReach {...reach} />
        {label(MODIFIER_LABELS[id], armed)}
        {latch === 'locked' ? <View style={styles.lockBar} /> : null}
      </Pressable>
    )
  }

  const builtInKey = (id: string) => {
    const key = BUILT_IN.get(id)
    if (!key) {
      return null
    }
    const KeyIcon = KEY_ICONS.get(id)
    return (
      <Pressable
        key={id}
        style={itemStyle()}
        {...pressProps(key)}
        accessibilityRole="button"
        accessibilityLabel={terminalAccessoryKeyAccessibilityLabel(key, t) ?? key.label}
      >
        <KeyReach {...reach} />
        {KeyIcon ? icon(KeyIcon) : label(key.label)}
      </Pressable>
    )
  }

  const customKey = (item: Extract<TerminalToolbarItem, { kind: 'custom' }>) => {
    const key = customById.get(item.customId)
    if (!key) {
      return null
    }
    return (
      <Pressable
        key={item.id}
        style={itemStyle()}
        disabled={!canSend}
        onPressIn={() => touch.arm(item.id)}
        onPress={(event) =>
          touch.fire(
            item.id,
            event,
            () => void handleAccessoryKey(createTerminalLiveCustomKeyInput(key))
          )
        }
        onLongPress={() => {
          if (touch.stillArmed(item.id)) {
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
        <KeyReach {...reach} />
        <ToolbarCustomLabel text={key.label} rail={rail} />
      </Pressable>
    )
  }

  const render = (item: TerminalToolbarItem) => {
    switch (item.kind) {
      case 'action':
        return action(item.id)
      case 'modifier':
        return modifier(item.id)
      case 'key':
        return builtInKey(item.id)
      case 'custom':
        return customKey(item)
    }
  }

  const agentKeys = smartKeys ? (
    <ToolbarAgentKeys
      keySet={smartKeys}
      disabled={!canSend}
      rail={rail}
      touch={touch}
      onPress={onSmartKey}
    />
  ) : null
  const anchor = railAnchor ?? padAnchor

  return (
    <View>
      {pad.mounted && anchor !== null ? (
        <MotionView
          ref={pad.motion.ref}
          pointerEvents={padShown ? 'box-none' : 'none'}
          style={[
            StyleSheet.absoluteFill,
            styles.padLayer,
            pad.motion.style,
            { transformOrigin: [anchor, rail ? 0 : TOOLBAR_HEIGHT / 2, 0] }
          ]}
        >
          <MobileTerminalDirectionPad
            placement={placement}
            anchorCenter={anchor}
            above={rail ? 0 : TOOLBAR_HEIGHT}
            width={width}
            maxBottom={maxPadBottom}
            pressProps={(key) =>
              padShown ? pressProps(key) : { ...pressProps(key), disabled: true }
            }
            onPlacementChange={persistPlacement}
          />
        </MotionView>
      ) : null}
      {rail ? (
        <TerminalToolbarRail
          touch={touch}
          scrollRef={scrollRef}
          pad={railPad}
          pressProps={pressProps}
          canSend={canSend}
          onEnter={onEnter}
          cancelRepeat={cancelAccessoryRepeat}
        >
          {agentKeys}
          {agentKeys ? <View style={railStyles.divider} /> : null}
          {items.map(render)}
          {trailing}
        </TerminalToolbarRail>
      ) : (
        <View ref={keepsKeyboard} style={styles.pill} {...touch.rowTouchHandlers}>
          <View style={styles.items}>
            <ScrollView
              ref={scrollRef}
              horizontal
              onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
              style={statusShown && styles.hiddenItems}
              pointerEvents={statusShown ? 'none' : 'auto'}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.itemsContent}
              // Why: default tap handling makes the first key tap dismiss the keyboard and get swallowed (#5106).
              keyboardShouldPersistTaps="always"
              onScroll={touch.onScroll}
              scrollEventThrottle={16}
            >
              {items.map(render)}
              {agentKeysShown ? (
                <>
                  <View style={styles.itemsDivider} />
                  {agentKeys}
                </>
              ) : (
                fillKeyIds.map(builtInKey)
              )}
            </ScrollView>
            {statusShown ? (
              <View style={styles.status} pointerEvents="box-none">
                {status}
              </View>
            ) : null}
          </View>
          <View style={styles.trailing}>{trailing}</View>
        </View>
      )}
      <AppColorScheme>
        <MobileTerminalHistorySheet
          visible={historyOpen}
          activeHandle={controller.tabState.activeHandle}
          canSend={canSend}
          isBracketedPaste={() => isActiveTerminalBracketedPaste(controller)}
          onClose={() => setHistoryOpen(false)}
          onSend={(text, options) => sendTerminalHistoryText(controller, text, options)}
        />
      </AppColorScheme>
    </View>
  )
}
