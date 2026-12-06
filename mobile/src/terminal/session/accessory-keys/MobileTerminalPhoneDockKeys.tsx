import { useCallback, useMemo, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useWindowDimensions, type HostInstance, type ScrollViewInstance } from 'react-native'
import { Image, Paperclip, Plus, type LucideIcon } from 'lucide-react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../../platform/keyboard/keyboard-persisting-taps'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { cn, ScrollView, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import type {
  AgentSmartKey,
  AgentSmartKeySet
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import { SIDEBAR_SWIPE_OWNER_ATTRIBUTE } from '../../document/surface-input/sidebar-swipe-handoff'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { createTerminalKeyChordInput } from '../../key-input/terminal-key-chord-input'
import {
  SPECIAL_KEY_LABELS,
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel,
  terminalSpecialKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { PhoneDockKey } from './PhoneDockKey'
import { sendPhoneDockShortcut } from './phone-dock-shortcuts'
import { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'
import { usePhoneDockKeyPresses } from './use-phone-dock-key-presses'
import { KeyCap, type KeyCapTone } from './terminal-key-cap'
import { PANEL_GAP, PANEL_PADDING, TOOLBAR_MARGIN } from './terminal-toolbar-styles'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
const builtIn = (id: string): TerminalAccessoryKey => BUILT_IN.get(id)!
// The Ctrl combos people reach for, by name; the toolbar and keyboard cover the rest.
const SHORTCUT_IDS = ['ctrlC', 'ctrlL', 'ctrlR', 'ctrlD', 'ctrlZ', 'ctrlW'] as const
// What the toolbar, D-pad and keyboard don't already have.
const EXTRA_SPECIAL_IDS = ['home', 'end', 'pageUp', 'pageDown']
const PLAIN = { ctrl: false, alt: false, shift: false }

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>

/**
 * The toolbar's Shortcuts panel: named Ctrl combos, the few keys the toolbar lacks, the agent's
 * keys, your own keys and attachments. Desktop width lives in the terminal's ⋯ menu. It scrolls inside a fixed height, keeps the keyboard up and
 * stays open while keys are sent; pickers and dialogs close it first.
 */
export function MobileTerminalPhoneDockKeys({
  controller,
  height,
  smartKeys: latestSmartKeys,
  preparePress,
  keyboardPresses,
  keyboardHold,
  sendSmartKey,
  moreRef,
  onCollapse
}: {
  controller: MobileSessionController
  height: number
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
  const colors = useUiColors()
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
    screen.width - insets.left - insets.right - 2 * TOOLBAR_MARGIN - 2 - 2 * PANEL_PADDING
  const halfWidth = Math.floor((innerWidth - PANEL_GAP) / 2)

  // A 44 control tile: Paper's fill, pressed fill-pressed.
  const panelKey = (
    pressed: boolean,
    children: ReactNode,
    tone: KeyCapTone,
    off: boolean,
    className: string
  ) => (
    <KeyCap
      pressed={pressed}
      tone={tone}
      disabled={off}
      className={cn('h-11 min-w-11 gap-1 rounded-md', className)}
    >
      {children}
    </KeyCap>
  )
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
        style={extra.width === undefined ? null : { width: extra.width }}
        className={cn(extra.flex && 'flex-1')}
        disabled={off}
        {...once(id, send)}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {({ pressed }) =>
          panelKey(
            pressed,
            children,
            extra.armed ? 'brand' : 'fill',
            off,
            extra.flex ? 'px-1' : 'px-3'
          )
        }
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
        <Text
          variant="footnote"
          tone="muted"
          numberOfLines={1}
          accessibilityRole="header"
          className="mb-2 px-1"
        >
          {title}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">{children}</View>
    </View>
  )
  const action = (
    id: string,
    ActionIcon: LucideIcon,
    text: string,
    onPress: () => void,
    disabled: boolean
  ) =>
    cell(
      id,
      onPress,
      text,
      <>
        <Icon icon={ActionIcon} size={20} color={colors.foreground} />
        <Text numberOfLines={1} className="shrink">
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
      className="px-4 pb-2"
      style={{ height }}
      role="group"
      accessibilityLabel={t('session.terminalToolbar.shortcuts', 'Shortcuts')}
      {...touch.rowTouchHandlers}
    >
      {/* A card of the pill's surface floating above it. */}
      <View className="flex-1 overflow-hidden rounded-xl border border-separator bg-card">
        <ScrollView
          ref={scrollRef}
          contentContainerClassName="gap-4 p-3"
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
              variant="dock"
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
                  <Text numberOfLines={1} className="flex-1">
                    {shortcutNames[id]}
                  </Text>
                  <Text variant="mono" tone="muted">{`⌃${key.label.slice(-1)}`}</Text>
                </>,
                { width: halfWidth }
              )
            })
          )}
          {section(t('session.terminalMoreKeys.keys', 'Keys'), [
            cell(
              'latch:alt',
              () => dockKeys.tapModifier('alt'),
              t('session.accessoryKeys.alt', 'Alt'),
              <Text
                variant="mono"
                weight="medium"
                tone={altLatch !== 'off' ? 'onBrand' : 'foreground'}
              >
                {t('session.accessoryKeys.alt', 'Alt')}
              </Text>,
              { flex: true, armed: altLatch !== 'off' }
            ),
            ...extraKeys.map((key) =>
              cell(
                key.id,
                () => void preparePress(key).tap(),
                terminalAccessoryKeyAccessibilityLabel(key, t) ?? key.label,
                <Text variant="mono" weight="medium" numberOfLines={1}>
                  {key.label}
                </Text>,
                { flex: true }
              )
            )
          ])}
          {section(t('session.terminalMoreKeys.yourKeys', 'Your keys'), [
            ...customKeys.map((custom) => {
              const id = `custom:${custom.id}`
              return (
                <PhoneDockKey
                  key={id}
                  className="max-w-full"
                  disabled={!canSend}
                  {...once(id, () => void prepareAccessoryPress({ bytes: custom.bytes }).tap())}
                  onLongPress={() => {
                    if (touch.stillArmed(id)) {
                      triggerMediumImpact()
                      closeThen(() => controller.setDeleteKeyTarget(custom))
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
                  {({ pressed }) =>
                    panelKey(
                      pressed,
                      <Text variant="mono" weight="medium" numberOfLines={1}>
                        {custom.label}
                      </Text>,
                      'fill',
                      !canSend,
                      'px-3'
                    )
                  }
                </PhoneDockKey>
              )
            }),
            <PhoneDockKey
              key="add"
              className="max-w-full"
              onPress={() => closeThen(() => controller.setShowCustomKeyModal(true))}
              accessibilityRole="button"
              accessibilityLabel={t('session.terminalMoreKeys.addCustomKey', 'Add custom key')}
            >
              {({ pressed }) =>
                panelKey(
                  pressed,
                  <>
                    <Icon icon={Plus} size={20} color={colors.mutedForeground} />
                    <Text tone="muted">{t('session.terminalMoreKeys.add', 'Add')}</Text>
                  </>,
                  'clear',
                  false,
                  'border border-separator px-3'
                )
              }
            </PhoneDockKey>
          ])}
          {section(null, [
            action(
              'photo',
              Image,
              isAttaching
                ? t('session.terminalLiveInputStatus.uploading', 'Uploading…')
                : t('session.terminalMoreKeys.photo', 'Photo'),
              forThisTerminal(() => void controller.attachImage('library', onCollapse)),
              !canSend || isAttachmentBusy
            ),
            action(
              'file',
              Paperclip,
              t('session.terminalMoreKeys.file', 'File'),
              forThisTerminal(() => void controller.attachImage('files', onCollapse)),
              !canSend || isAttachmentBusy
            )
          ])}
        </ScrollView>
      </View>
    </View>
  )
}
