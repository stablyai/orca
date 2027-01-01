import { useEffect, type ReactNode, type RefObject } from 'react'
import {
  Pressable,
  ScrollView,
  View,
  type PressableProps,
  type ScrollViewInstance
} from 'react-native'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerDownLeft
} from 'lucide-react-native'
import {
  NavBarButton,
  NavBarButtonGroup,
  RailCapsule
} from '../../../components/nav-bar/NavBarButton'
import { NavRailSlot } from '../../../layout/nav-rail'
import { useSideRailStrip } from '../../../layout/side-rail'
import { sideRailLayout } from '../../../layout/side-rail-strip'
import { useSideRailButton } from '../../../layout/side-rail-button-size'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import {
  TERMINAL_ACCESSORY_KEY_DEFINITIONS,
  terminalAccessoryKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'
import type { TerminalToolbarItem } from '../../key-input/terminal-toolbar-items'
import { KeyReach } from './KeyReach'
import { terminalRailStylesSheet } from './terminal-rail-styles'
import { DIRECTION_PAD_HEIGHT, terminalToolbarStylesSheet } from './terminal-toolbar-styles'
import type { useTerminalKeyRowTouch } from './use-terminal-key-row-touch'

const builtIn = (id: string): TerminalAccessoryKey =>
  TERMINAL_ACCESSORY_KEY_DEFINITIONS.find((key) => key.id === id)!
const ENTER = builtIn('enter')
// Up and down take the pad's width; left and right reach over the strip's own free sides.
const PAD_ROWS = [
  [{ key: builtIn('arrowUp'), Icon: ChevronUp, reach: { top: 6, bottom: 0 } }],
  [
    { key: builtIn('arrowLeft'), Icon: ChevronLeft, reach: { top: 0, bottom: 0, left: 12 } },
    { key: builtIn('arrowRight'), Icon: ChevronRight, reach: { top: 0, bottom: 0, right: 20 } }
  ],
  [{ key: builtIn('arrowDown'), Icon: ChevronDown, reach: { top: 0, bottom: 6 } }]
]

/** What the strip has room for, and where the floating pad stands beside it. */
export function useToolbarRailRoom({
  rail,
  padButton,
  directionPadEnabled,
  maxPadBottom,
  width
}: {
  rail: boolean
  /** The user keeps the D-pad button on the toolbar. */
  padButton: boolean
  directionPadEnabled: boolean
  maxPadBottom: number
  width: number
}) {
  const strip = useSideRailStrip()
  const overKeyboard = strip !== null && !sideRailLayout(strip, ['keys']).slots.includes('main')
  // Over the keyboard the strip has no room for the arrows' own pad, so the D-pad button is back.
  const railPad = rail && directionPadEnabled && !overKeyboard
  // Sideways over the keyboard the terminal is too short to float the pad.
  const tooShort = maxPadBottom > 0 && maxPadBottom < DIRECTION_PAD_HEIGHT
  return {
    overKeyboard,
    railPad,
    // Without either pad the arrows are keys, as "Show D-pad" says.
    arrowKeys: rail && !railPad && (!directionPadEnabled || !padButton || tooShort),
    // The edge the pad's button is on.
    railAnchor: rail ? (strip?.side === 'left' ? 0 : width) : null
  }
}

const ARROW_IDS = ['arrowUp', 'arrowDown', 'arrowLeft', 'arrowRight']

/** The user's items less what the strip draws by itself: the arrows' pad, and Enter, which the keyboard has while typing. */
export function railToolbarItems(
  saved: readonly TerminalToolbarItem[],
  { railPad, arrowKeys }: { railPad: boolean; arrowKeys: boolean }
): TerminalToolbarItem[] {
  const arrows = ARROW_IDS.filter((id) => !saved.some((item) => item.id === id)).map(
    (id): TerminalToolbarItem => ({ kind: 'key', id })
  )
  const items = saved.flatMap((item) =>
    item.id === 'enter' || (item.id === 'dpad' && railPad)
      ? []
      : item.id === 'dpad' && arrowKeys
        ? arrows
        : [item]
  )
  return arrowKeys && !saved.some((item) => item.id === 'dpad') ? [...items, ...arrows] : items
}

type Props = {
  /** The pill's own items, stood on end. */
  children: ReactNode
  touch: ReturnType<typeof useTerminalKeyRowTouch>
  scrollRef: RefObject<ScrollViewInstance | null>
  /** The arrows as a round pad under the items. */
  pad: boolean
  pressProps: (key: TerminalAccessoryKey) => PressableProps
  canSend: boolean
  onEnter: () => void
  cancelRepeat: () => void
}

/** The terminal's pill in the iPhone Duo's side strip: its keys scroll, over the arrows and Enter. */
export function TerminalToolbarRail(props: Props) {
  const t = useMobileTranslation()
  return (
    <>
      <NavRailSlot slot="keys">
        <RailKeys {...props} />
      </NavRailSlot>
      <NavRailSlot slot="main">
        <NavBarButtonGroup rail main>
          <NavBarButton
            icon={CornerDownLeft}
            accessibilityLabel={terminalAccessoryKeyAccessibilityLabel(ENTER, t) ?? ENTER.label}
            disabled={!props.canSend}
            onPress={props.onEnter}
          />
        </NavBarButtonGroup>
      </NavRailSlot>
    </>
  )
}

function RailKeys({ children, touch, scrollRef, pad, pressProps, canSend, cancelRepeat }: Props) {
  const railStyles = useThemedStyles(terminalRailStylesSheet)
  const { size } = useSideRailButton()
  // A key held as the strip takes it away never reports its release.
  useEffect(() => cancelRepeat, [cancelRepeat, pad])
  return (
    <View style={railStyles.rail} pointerEvents="box-none">
      <RailCapsule style={[railStyles.capsule, { width: size }]}>
        <View style={railStyles.scroll} {...touch.rowTouchHandlers}>
          <ScrollView
            ref={scrollRef}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={railStyles.items}
            keyboardShouldPersistTaps="always"
            onScroll={touch.onScroll}
            scrollEventThrottle={16}
          >
            {children}
          </ScrollView>
        </View>
      </RailCapsule>
      {pad ? <RailPad size={size} pressProps={pressProps} canSend={canSend} /> : null}
    </View>
  )
}

function RailPad({
  size,
  pressProps,
  canSend
}: Pick<Props, 'pressProps' | 'canSend'> & { size: number }) {
  const styles = useThemedStyles(terminalToolbarStylesSheet)
  const railStyles = useThemedStyles(terminalRailStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <RailCapsule style={[railStyles.pad, { width: size }]}>
      <View
        style={railStyles.padKeys}
        role="group"
        accessibilityLabel={t('session.terminalToolbar.directionPad', 'D-pad')}
      >
        {PAD_ROWS.map((row) => (
          <View key={row[0]?.key.id} style={railStyles.padRow}>
            {row.map(({ key, Icon, reach }) => (
              <Pressable
                key={key.id}
                style={({ pressed }) => [
                  railStyles.padKey,
                  pressed && styles.pressed,
                  !canSend && styles.disabled
                ]}
                {...pressProps(key)}
                accessibilityRole="button"
              >
                <KeyReach {...reach} />
                <Icon size={20} color={colors.textPrimary} strokeWidth={2} />
              </Pressable>
            ))}
          </View>
        ))}
      </View>
    </RailCapsule>
  )
}
