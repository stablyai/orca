import { useEffect, type RefObject } from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type GestureResponderEvent,
  type ScrollViewInstance
} from 'react-native'
import { ClipboardPaste, Ellipsis } from 'lucide-react-native'
import { triggerMediumImpact } from '../../../platform/haptics/haptics'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import type {
  AgentSmartKey,
  AgentSmartKeySet
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import { TERMINAL_KEY_HIT_SLOP, terminalDockStylesSheet } from './terminal-dock-styles'
import { MobileSessionSmartKeys } from './MobileSessionSmartKeys'
import { MobileSessionLatchKeys } from './MobileSessionLatchKeys'
import type { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'
import type { useTerminalDockKeyPresses } from './use-terminal-dock-key-presses'
import {
  PHONE_KEY_MAX_FONT_SCALE,
  type PhoneTerminalKeyId,
  type PhoneTerminalKeyRowsPlan
} from './phone-terminal-key-rows'

const BUILT_IN = new Map(TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((key) => [key.id, key]))
type Presses = ReturnType<typeof useTerminalDockKeyPresses>

// The phone's key rows above the live input: full-size keys that never scroll, Paste and Enter included.
export function MobileSessionPhoneKeyRows({
  containerRef,
  controller,
  plan,
  touch,
  scrollRef,
  smartKeys,
  moreKeysOpen,
  onMoreKeys,
  presses
}: {
  containerRef: (node: unknown) => void
  controller: MobileSessionController
  plan: PhoneTerminalKeyRowsPlan
  touch: ReturnType<typeof useTerminalKeyRowTouch>
  scrollRef: RefObject<ScrollViewInstance | null>
  smartKeys: AgentSmartKeySet | null
  moreKeysOpen: boolean
  onMoreKeys: () => void
  presses: Presses
}) {
  const styles = useThemedStyles(terminalDockStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const {
    customKeys,
    setDeleteKeyTarget,
    canPaste,
    canSend,
    handleAccessoryKey,
    handlePaste,
    cancelAccessoryRepeat,
    dockKeys
  } = controller
  // Turning the phone can move a held ⌫ or arrow to another row; an unmounting key never fires onPressOut.
  const layout = plan.rows.map((row) => row.ids.join(' ')).join('|')
  useEffect(() => cancelAccessoryRepeat, [layout, cancelAccessoryRepeat])
  const { sendKeyLabel, sendSmartKey, builtInPressProps } = presses
  const shownCustomKeys = customKeys.filter((key) => key.visible !== false)
  const sized = (id: PhoneTerminalKeyId) => ({ minWidth: plan.minWidths[id] })
  const keyStyle =
    (id: PhoneTerminalKeyId, off = !canSend) =>
    ({ pressed }: { pressed: boolean }) => [
      styles.phoneKey,
      sized(id),
      id === 'enter' && styles.phoneEnterKey,
      pressed && styles.keyPressed,
      off && styles.disabled
    ]
  const label = (text: string, primary = false) => (
    <Text
      style={[styles.keyText, primary && styles.smartKeyPrimaryText]}
      numberOfLines={1}
      maxFontSizeMultiplier={PHONE_KEY_MAX_FONT_SCALE}
    >
      {text}
    </Text>
  )
  const builtInKey = (id: PhoneTerminalKeyId) => {
    const key: TerminalAccessoryKey = BUILT_IN.get(id)!
    return (
      <Pressable key={id} style={keyStyle(id)} {...builtInPressProps(key)}>
        {label(key.label, id === 'enter')}
      </Pressable>
    )
  }
  const renderKey = (id: PhoneTerminalKeyId) => {
    switch (id) {
      case 'ctrl':
      case 'alt':
        return (
          <MobileSessionLatchKeys
            key={id}
            ids={[id]}
            keyStyle={[styles.phoneKey, sized(id)]}
            maxFontSizeMultiplier={PHONE_KEY_MAX_FONT_SCALE}
            modifiers={dockKeys.modifiers}
            disabled={!canSend}
            onPressIn={() => touch.arm('latch')}
            onPress={(modifier, event) =>
              touch.fire('latch', event, () => dockKeys.tapModifier(modifier))
            }
          />
        )
      case 'paste':
        // The slot stays put with nothing to paste; availability is the clipboard's has-content check, never a read.
        return (
          <Pressable
            key={id}
            style={keyStyle(id, !canSend || !canPaste)}
            disabled={!canSend || !canPaste}
            onPressIn={() => touch.arm('paste')}
            onPress={(event) => touch.fire('paste', event, () => void handlePaste())}
            accessibilityRole="button"
            accessibilityLabel={t(
              'session.accessoryKeys.pasteFromClipboard',
              'Paste from clipboard'
            )}
            accessibilityState={{ disabled: !canSend || !canPaste }}
          >
            <ClipboardPaste size={18} color={colors.textPrimary} strokeWidth={2} />
          </Pressable>
        )
      case 'more':
        return (
          <Pressable
            key={id}
            style={({ pressed }) => [styles.phoneKey, sized(id), pressed && styles.keyPressed]}
            onPress={onMoreKeys}
            accessibilityRole="button"
            accessibilityLabel={t('session.accessoryKeys.moreKeys', 'More keys and actions')}
            accessibilityState={{ expanded: moreKeysOpen }}
          >
            <Ellipsis size={18} color={colors.textPrimary} strokeWidth={2.2} />
          </Pressable>
        )
      default:
        return builtInKey(id)
    }
  }
  return (
    <View ref={containerRef} style={styles.phoneKeys} {...touch.rowTouchHandlers}>
      {/* Agent keys and the user's own keep their scrolling strip, so the rows below never move. */}
      {smartKeys || shownCustomKeys.length > 0 ? (
        <ScrollView
          ref={scrollRef}
          style={styles.phoneKeyStrip}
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
              onPress={(key: AgentSmartKey, event: GestureResponderEvent) =>
                touch.fire(`smart:${key.id}`, event, () => sendSmartKey(key))
              }
            />
          ) : null}
          {shownCustomKeys.map((key) => (
            <Pressable
              key={key.id}
              style={({ pressed }) => [
                styles.key,
                styles.customKey,
                pressed && styles.keyPressed,
                !canSend && styles.disabled
              ]}
              disabled={!canSend}
              hitSlop={TERMINAL_KEY_HIT_SLOP}
              onPressIn={() => touch.arm(key.id)}
              onPress={(event) =>
                touch.fire(key.id, event, () => void handleAccessoryKey({ bytes: key.bytes }))
              }
              onLongPress={() => {
                triggerMediumImpact()
                setDeleteKeyTarget(key)
              }}
              delayLongPress={400}
              accessibilityRole="button"
              accessibilityLabel={sendKeyLabel(key.label)}
              accessibilityHint={t(
                'session.terminalMoreKeys.deleteKeyHint',
                'Long press to delete this key'
              )}
            >
              <Text style={styles.keyText} numberOfLines={1}>
                {key.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {plan.rows.map((row) => (
        <View
          key={row.ids.join(' ')}
          style={[styles.phoneKeyRow, { gap: row.gap, paddingHorizontal: plan.inset }]}
        >
          {row.ids.map(renderKey)}
        </View>
      ))}
    </View>
  )
}
