import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import { useCallback, useMemo, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import {
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type HostInstance,
  type ScrollViewInstance
} from 'react-native'
import { Image, Paperclip, Plus, type LucideIcon } from 'lucide-react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useSystemTextScale } from '../../../theme/use-system-text-scale'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { AgentSmartKey, AgentSmartKeySet } from '#shared/terminal/input/agent-smart-keys'
import { SIDEBAR_SWIPE_OWNER_ATTRIBUTE } from '../../document/surface-input/sidebar-swipe-handoff'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { createTerminalKeyChordInput } from '../../key-input/terminal-key-chord-input'
import {
  SPECIAL_KEY_LABELS,
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel,
  terminalSpecialKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import { createTerminalLiveCustomKeyInput } from '../../live-input/terminal-live-accessory-input'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { PhoneDockKey } from './PhoneDockKey'
import { sendPhoneDockShortcut } from './phone-dock-shortcuts'
import { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'
import { usePhoneDockKeyPresses } from './use-phone-dock-key-presses'
import {
  PANEL_PADDING,
  TOOLBAR_MARGIN,
  terminalToolbarStylesSheet
} from './terminal-toolbar-styles'
import { spacing } from '../../../theme/mobile-theme'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
// The Ctrl combos people reach for, by name; the toolbar and keyboard cover the rest.
const SHORTCUT_IDS = ['ctrlC', 'ctrlL', 'ctrlR', 'ctrlD', 'ctrlZ', 'ctrlW'] as const
// What the toolbar, D-pad and keyboard don't already have.
const EXTRA_SPECIAL_IDS = ['home', 'end', 'pageUp', 'pageDown']
const LARGE_TEXT_SCALE = 1.25
const PLAIN = { ctrl: false, alt: false, shift: false }

type PreparedPress = ReturnType<MobileSessionGroups['accessorySelection']['prepareAccessoryPress']>

export type MobileTerminalPhoneDockKeysController = Pick<
  MobileSessionGroups,
  | 'screenLayout'
  | 'tabState'
  | 'keyPreferences'
  | 'selection'
  | 'liveInput'
  | 'accessorySelection'
  | 'attachments'
  | 'dockKeys'
>

/**
 * The toolbar's Shortcuts panel: named Ctrl combos, the few keys the toolbar lacks, the agent's
 * keys, your own keys and attachments. Desktop width lives in the terminal's ⋯ menu. It scrolls inside a fixed height, keeps the keyboard up and
 * stays open while keys are sent; pickers and dialogs close it first.
 */
export function MobileTerminalPhoneDockKeys({
  controller,
  height,
  width,
  smartKeys: latestSmartKeys,
  preparePress,
  keyboardPresses,
  keyboardHold,
  sendSmartKey,
  moreRef,
  onCollapse
}: {
  controller: MobileTerminalPhoneDockKeysController
  height: number
  /** Beside the Duo's strip; elsewhere the screen's, less its insets. */
  width?: number
  smartKeys: AgentSmartKeySet | null
  /** A key with the held Shift, Ctrl or Alt, as the toolbar sends it. */
  preparePress: (key: TerminalAccessoryKey) => PreparedPress
  /** The toolbar's keyboard presses, shared so a press is owned once whichever key it's on. */
  keyboardPresses: ReturnType<typeof useKeyboardButtonPresses>
  /** The toolbar's keyboard hold release, which also ends a key's lost keyboard press. */
  keyboardHold: ReturnType<typeof useKeyboardHoldRelease>
  sendSmartKey: (key: AgentSmartKey) => void
  moreRef: RefObject<HostInstance | null>
  onCollapse: () => void
}) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { activeHandle } = controller.tabState
  const { activeHandleRef } = controller.selection
  const { canSend } = controller.liveInput
  const { customKeys } = controller.keyPreferences
  const { dockKeys } = controller
  const { insets } = controller.screenLayout
  const { isAttaching, isAttachmentBusy } = controller.attachments
  const { prepareAccessoryPress, cancelAccessoryRepeat } = controller.accessorySelection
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
    ownsDelete: false,
    regionRef,
    moreRef
  })
  const extraKeys = useMemo(
    () => [
      builtIn('shiftTab'),
      ...EXTRA_SPECIAL_IDS.map((id): TerminalAccessoryKey => ({
        id,
        label: SPECIAL_KEY_LABELS[id]!,
        bytes: createTerminalKeyChordInput({ key: id, ...PLAIN })!.bytes,
        accessibilityLabel: terminalSpecialKeyAccessibilityLabel(id, t)
      }))
    ],
    [t]
  )
  const innerWidth =
    (width ?? screen.width - insets.left - insets.right) -
    2 * TOOLBAR_MARGIN -
    2 -
    2 * PANEL_PADDING
  // Large text would cut the names to a letter or two, so fewer keys share a row.
  const largeText = useSystemTextScale() >= LARGE_TEXT_SCALE
  const columns = (count: number) => Math.floor((innerWidth - (count - 1) * spacing.sm) / count)
  const shortcutWidth = columns(largeText ? 1 : 2)
  const extraKey = largeText ? { width: columns(3) } : { flex: true }

  const cell = (
    id: string,
    send: () => void,
    label: string,
    children: ReactNode,
    extra: { width?: number; flex?: boolean; armed?: boolean; disabled?: boolean } = {}
  ) => {
    const off = extra.disabled ?? !canSend
    return (
      <PhoneDockKey
        key={id}
        style={({ pressed }) => [
          styles.panelKey,
          extra.width === undefined ? null : { width: extra.width },
          extra.flex && styles.panelKeyFlex,
          extra.armed && styles.itemArmed,
          pressed && styles.pressed,
          off && styles.disabled
        ]}
        disabled={off}
        {...once(id, send)}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {children}
      </PhoneDockKey>
    )
  }
  const shortcutNames: Record<(typeof SHORTCUT_IDS)[number], string> = {
    ctrlC: t('session.terminalToolbar.interrupt', 'Interrupt'),
    ctrlL: t('session.terminalToolbar.clearScreen', 'Clear screen'),
    ctrlR: t('session.terminalToolbar.searchHistory', 'Search history'),
    ctrlD: t('session.terminalToolbar.endInput', 'End input'),
    ctrlZ: t('session.terminalToolbar.suspend', 'Suspend'),
    ctrlW: t('session.terminalToolbar.deleteWord', 'Delete word')
  }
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
  const section = (title: string | null, children: ReactNode) => (
    <View>
      {title ? (
        <Text style={styles.panelHeading} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      <View style={styles.panelGrid}>{children}</View>
    </View>
  )
  const action = (
    id: string,
    Icon: LucideIcon,
    text: string,
    onPress: () => void,
    disabled: boolean
  ) =>
    cell(
      id,
      onPress,
      text,
      <>
        <Icon size={16} color={colors.textPrimary} strokeWidth={2} />
        <Text style={styles.panelActionText} numberOfLines={1}>
          {text}
        </Text>
      </>,
      { flex: true, disabled }
    )
  const smartKeys = touch.shown
  const altLatch = dockKeys.modifiers.alt
  return (
    <View
      ref={setRegion}
      style={[styles.panelFrame, { height, width }]}
      role="group"
      accessibilityLabel={t('session.terminalToolbar.shortcuts', 'Shortcuts')}
      {...touch.rowTouchHandlers}
    >
      <View style={styles.panel}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.panelContent}
          // Why: default tap handling makes the first key tap dismiss the keyboard and get swallowed (#5106).
          keyboardShouldPersistTaps="always"
          onScroll={touch.onScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
        >
          {smartKeys ? (
            <MobileSessionSmartKeys
              keySet={smartKeys}
              disabled={!canSend}
              groupStyle={styles.panelSmartGroup}
              KeyComponent={PhoneDockKey}
              onPressIn={(key) => touch.arm(`smart:${key.id}`)}
              onPress={(key, event) =>
                touch.fire(`smart:${key.id}`, event, () => sendSmartKey(key))
              }
            />
          ) : null}
          {section(
            t('session.terminalToolbar.shortcuts', 'Shortcuts'),
            SHORTCUT_IDS.map((id) => {
              const key = builtIn(id)
              return cell(
                id,
                () => sendPhoneDockShortcut(key, controller),
                terminalAccessoryKeyAccessibilityLabel(key, t) ?? shortcutNames[id],
                <>
                  <Text style={styles.panelWord} numberOfLines={1}>
                    {shortcutNames[id]}
                  </Text>
                  <Text style={styles.panelCombo}>{`⌃${key.label.slice(-1)}`}</Text>
                </>,
                { width: shortcutWidth }
              )
            })
          )}
          {section(t('session.terminalMoreKeys.keys', 'Keys'), [
            cell(
              'latch:alt',
              () => dockKeys.tapModifier('alt'),
              t('session.accessoryKeys.alt', 'Alt'),
              <Text style={[styles.panelKeyText, altLatch !== 'off' && styles.itemTextArmed]}>
                {t('session.accessoryKeys.alt', 'Alt')}
              </Text>,
              { ...extraKey, armed: altLatch !== 'off' }
            ),
            ...extraKeys.map((key) =>
              cell(
                key.id,
                () => void preparePress(key).tap(),
                terminalAccessoryKeyAccessibilityLabel(key, t) ?? key.label,
                <Text style={styles.panelKeyText} numberOfLines={1}>
                  {key.label}
                </Text>,
                extraKey
              )
            )
          ])}
          {section(t('session.terminalMoreKeys.yourKeys', 'Your keys'), [
            ...customKeys.map((custom) => {
              const id = `custom:${custom.id}`
              return (
                <PhoneDockKey
                  key={id}
                  style={({ pressed }) => [
                    styles.panelKey,
                    styles.panelCustomKey,
                    pressed && styles.pressed,
                    !canSend && styles.disabled
                  ]}
                  disabled={!canSend}
                  {...once(
                    id,
                    () => void prepareAccessoryPress(createTerminalLiveCustomKeyInput(custom)).tap()
                  )}
                  onLongPress={() => {
                    if (touch.stillArmed(id)) {
                      triggerMediumImpact()
                      closeThen(() => controller.keyPreferences.setDeleteKeyTarget(custom))
                    }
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
                  <Text style={styles.panelKeyText} numberOfLines={1}>
                    {custom.label}
                  </Text>
                </PhoneDockKey>
              )
            }),
            <PhoneDockKey
              key="add"
              style={({ pressed }) => [
                styles.panelKey,
                styles.panelCustomKey,
                styles.panelAddKey,
                pressed && styles.pressed
              ]}
              onPress={() => closeThen(() => controller.keyPreferences.setShowCustomKeyModal(true))}
              accessibilityRole="button"
              accessibilityLabel={t('session.terminalMoreKeys.addCustomKey', 'Add custom key')}
            >
              <Plus size={15} color={colors.textSecondary} strokeWidth={2.2} />
              <Text style={styles.panelAddText}>{t('session.terminalMoreKeys.add', 'Add')}</Text>
            </PhoneDockKey>
          ])}
          {section(null, [
            action(
              'photo',
              Image,
              isAttaching
                ? t('session.terminalLiveInputStatus.uploading', 'Uploading…')
                : t('session.terminalMoreKeys.photo', 'Photo'),
              forThisTerminal(() => void controller.attachments.attachImage('library', onCollapse)),
              !canSend || isAttachmentBusy
            ),
            action(
              'file',
              Paperclip,
              t('session.terminalMoreKeys.file', 'File'),
              forThisTerminal(() => void controller.attachments.attachImage('files', onCollapse)),
              !canSend || isAttachmentBusy
            )
          ])}
        </ScrollView>
      </View>
    </View>
  )
}
