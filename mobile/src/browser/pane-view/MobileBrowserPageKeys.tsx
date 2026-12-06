import { useRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { KeyboardOff, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { KeyCap } from '../../terminal/session/accessory-keys/terminal-key-cap'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'

// The terminal key rail's look (terminal-key-cap.tsx): 32 keys in a 46 row. Each key's Pressable
// is the row's full height, since the page ignores hitSlop.
const KEY_CLASS = 'h-8 min-w-9 gap-1 rounded-md px-2'
const TARGET_CLASS = 'h-[46px] justify-center'

type PageKey = { key: string; label: string }

const KEYS: readonly PageKey[] = [
  { key: 'Escape', label: 'Esc' },
  { key: 'Tab', label: 'Tab' },
  { key: 'Shift+Tab', label: '⇧Tab' }
]
const ARROWS: readonly PageKey[] = [
  { key: 'ArrowUp', label: '↑' },
  { key: 'ArrowDown', label: '↓' },
  { key: 'ArrowLeft', label: '←' },
  { key: 'ArrowRight', label: '→' }
]

type Modifier = { name: string; label: string }

/** The host's own modifier names, so a Windows or Linux page never offers Command. */
function hostModifiers(hostPlatform: string | undefined): readonly Modifier[] {
  if (hostPlatform === 'darwin') {
    return [
      { name: 'Meta', label: '⌘' },
      { name: 'Alt', label: '⌥' },
      { name: 'Control', label: '⌃' },
      { name: 'Shift', label: '⇧' }
    ]
  }
  const pc = [
    { name: 'Control', label: 'Ctrl' },
    { name: 'Alt', label: 'Alt' },
    { name: 'Shift', label: 'Shift' }
  ]
  return hostPlatform ? pc : [{ name: 'Meta', label: 'Cmd' }, ...pc]
}

/**
 * One row of keys over the keyboard while typing on the page. Long-press a key and the row offers
 * it with each modifier instead, in place, so the keyboard stays up.
 */
export function MobileBrowserPageKeys({
  bottomInset,
  keyboardLift,
  hostPlatform,
  onKey,
  onDone
}: {
  bottomInset: number
  keyboardLift: number
  hostPlatform: string | undefined
  onKey: (key: string) => void
  onDone: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const [held, setHeld] = useState<PageKey | null>(null)
  // The finger that long-pressed is still down; its release must not press the key now under it.
  const pressedSinceHoldRef = useRef(false)
  const hold = (pageKey: PageKey) => {
    triggerMediumImpact()
    pressedSinceHoldRef.current = false
    setHeld(pageKey)
  }
  const keyButton = (pageKey: PageKey, label: string, onPress: () => void) => (
    <Pressable
      key={label}
      className={TARGET_CLASS}
      onPressIn={() => {
        pressedSinceHoldRef.current = true
      }}
      onPress={() => {
        if (!held || pressedSinceHoldRef.current) {
          onPress()
        }
      }}
      onLongPress={held ? undefined : () => hold(pageKey)}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {({ pressed }) => (
        <KeyCap pressed={pressed} className={KEY_CLASS}>
          <Text variant="mono" weight="medium">
            {label}
          </Text>
        </KeyCap>
      )}
    </Pressable>
  )
  return (
    // Rides the keyboard over the bar it covers, so the page's size never changes while typing.
    <View
      ref={keepsKeyboard}
      className="absolute right-0 left-0 z-30 h-[46px] flex-row items-center gap-2 border-t-separator bg-background px-2"
      style={{
        borderTopWidth: StyleSheet.hairlineWidth,
        bottom: bottomInset,
        transform: [{ translateY: -keyboardLift }]
      }}
    >
      {held ? (
        <>
          {hostModifiers(hostPlatform)
            .filter((modifier) => !held.key.startsWith(`${modifier.name}+`))
            .map((modifier) =>
              keyButton(
                held,
                t('browser.pageKeys.modified', '{{modifier}} {{key}}', {
                  modifier: modifier.label,
                  key: held.label
                }),
                () => {
                  onKey(`${modifier.name}+${held.key}`)
                  setHeld(null)
                }
              )
            )}
          <View className="flex-1" />
          <GhostKey
            label={t('common.cancel', 'Cancel')}
            onPress={() => setHeld(null)}
            icon={<Icon icon={X} size={20} color={colors.foreground} />}
          />
        </>
      ) : (
        <>
          {KEYS.map((pageKey) => keyButton(pageKey, pageKey.label, () => onKey(pageKey.key)))}
          {/* One key split four ways, so all four arrows fit beside Esc and Tab. */}
          <View className="h-[46px] flex-row">
            <View
              pointerEvents="none"
              className="absolute top-[7px] right-0 left-0 h-8 rounded-md bg-fill"
            />
            {ARROWS.map((pageKey) => (
              <Pressable
                key={pageKey.key}
                className={TARGET_CLASS}
                onPress={() => onKey(pageKey.key)}
                onLongPress={() => hold(pageKey)}
                accessibilityRole="button"
                accessibilityLabel={pageKey.key}
              >
                {({ pressed }) => (
                  <MotionSurface
                    className="h-8 w-7 items-center justify-center rounded-md"
                    style={pressFillStyle(pressed, colors.fillPressed)}
                  >
                    <Text variant="mono" weight="medium">
                      {pageKey.label}
                    </Text>
                  </MotionSurface>
                )}
              </Pressable>
            ))}
          </View>
          <View className="flex-1" />
          <GhostKey
            label={t('browser.pageKeys.hideKeyboard', 'Hide keyboard')}
            onPress={onDone}
            icon={<Icon icon={KeyboardOff} size={20} color={colors.foreground} />}
          />
        </>
      )}
    </View>
  )
}

function GhostKey({
  label,
  icon,
  onPress
}: {
  label: string
  icon: React.ReactNode
  onPress: () => void
}) {
  return (
    <Pressable
      className={TARGET_CLASS}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {({ pressed }) => (
        <KeyCap pressed={pressed} tone="clear" className={KEY_CLASS}>
          {icon}
        </KeyCap>
      )}
    </Pressable>
  )
}
