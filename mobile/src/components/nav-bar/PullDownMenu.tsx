import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type HostInstance
} from 'react-native'
import { Check } from 'lucide-react-native'
import { usePressReadAhead } from '../../hooks/use-press-read-ahead'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { RouteModal } from '../../navigation/route-modal'
import { RouteBackActiveContext } from '../../navigation/route-shown'
import { useBackClaim } from '../../navigation/use-back-claim'
import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useSystemTextScale } from '../../theme/use-system-text-scale'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../sheets/ActionSheetModal'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import {
  placePullDownMenu,
  WIDE_MENU_WIDTH,
  type PullDownMenuPlacement
} from './pull-down-menu-placement'
import { useMotionState } from '../motion/page-motion'
import { MotionView } from '../motion/css-transition'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { MOTION_ROLES } from '../motion/motion-roles'
import { pressFeedbackStyle } from '../controls/press-feedback'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { fadeOutLikeness } from './menu-likeness'
import { useInWindowMenuFocusTrap } from './use-in-window-menu-focus-trap'

const { menuOpen, menuClose } = MOTION_ROLES
// A sheet still settling over a moving keyboard carries the button with it.
const KEYBOARD_SETTLE_MS = 300

type PullDownMenuGroups = readonly (readonly ActionSheetAction[])[]

type ClosedPullDownMenuItem = Omit<ActionSheetAction, 'onPress' | 'renderIcon'> & {
  renderedIcon?: ReactNode
}

type ClosedPullDownMenuSnapshot = {
  footer: string | null
  groups: readonly (readonly ClosedPullDownMenuItem[])[]
}

function freezeMenuGroups(
  groups: PullDownMenuGroups
): readonly (readonly ClosedPullDownMenuItem[])[] {
  return groups.map((group) =>
    group.map(({ onPress: _onPress, renderIcon, ...display }) =>
      renderIcon ? { ...display, renderedIcon: renderIcon() } : display
    )
  )
}

type PullDownMenuProps = {
  visible: boolean
  /** The button the menu drops from. */
  anchorRef: RefObject<HostInstance | null>
  /** Groups are separated by a thicker divider, like an iOS menu's sections; a builder runs only while placed. */
  groups: PullDownMenuGroups | (() => PullDownMenuGroups)
  /** Optional read-only caption below the last group; on a top-anchored menu, late updates never shift rows. */
  footer?: string | null
  align?: 'start' | 'end' | 'center'
  /** Labels wrap rather than cut off: a permission's scope can be its last words. */
  wrapLabels?: boolean
  /** For long names: a wider menu, two-line labels, each status under its label, and icons in front. */
  stacked?: boolean
  /** The open keyboard's height. Set (even 0) to draw in this window: a Modal of its own would close the keyboard. */
  keyboardInset?: number
  onClose: () => void
}

// The iOS pull-down: a small menu dropping from the button that opened it, instead of a sheet from the bottom.
export function PullDownMenu({
  visible,
  anchorRef,
  groups,
  footer,
  align,
  wrapLabels = false,
  stacked = false,
  keyboardInset,
  onClose
}: PullDownMenuProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const window = useWindowDimensions()
  const textScale = useSystemTextScale()
  const insets = useWindowSafeAreaInsets()
  const [placement, setPlacement] = useState<PullDownMenuPlacement | null>(null)
  // The Modal outlives `visible` by the exit fade, so the menu fades out instead of vanishing.
  const [presented, setPresented] = useState(visible)
  if (visible && !presented) {
    setPresented(true)
  }
  const pendingRef = useRef<(() => void) | null>(null)
  // The rows the user pressed fade out as they were, without retaining action closures.
  const [closedOn, setClosedOn] = useState<ClosedPullDownMenuSnapshot | null>(null)
  if (visible && closedOn) {
    setClosedOn(null)
  }
  const frozen = visible ? null : closedOn

  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    const place = () =>
      anchorRef.current?.measureInWindow((x, y, width, height) => {
        const anchor = { x, y, width, height }
        setPlacement(
          placePullDownMenu({
            anchor,
            window,
            insets,
            align,
            keyboard: keyboardInset ?? 0,
            menuWidth: stacked ? WIDE_MENU_WIDTH : undefined,
            textScale
          })
        )
      })
    place()
    if (keyboardInset === undefined) {
      return
    }
    const timer = setTimeout(place, KEYBOARD_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [
    anchorRef,
    visible,
    window.width,
    window.height,
    insets,
    align,
    keyboardInset,
    stacked,
    textScale
  ])

  // The modal goes once the close has played; reopening mid-close keeps it and grows back from there.
  useEffect(() => {
    if (visible || !presented) {
      return
    }
    const timer = setTimeout(() => {
      setPresented(false)
      setPlacement(null)
      setClosedOn(null)
    }, menuClose.opacityMs)
    return () => clearTimeout(timer)
  }, [presented, visible])

  // Such an action runs once the menu's modal is gone: iOS can't present over it, and a page's modal holds the focus.
  useEffect(() => {
    if (presented || !pendingRef.current) {
      return
    }
    const run = pendingRef.current
    pendingRef.current = null
    const frame = requestAnimationFrame(run)
    return () => cancelAnimationFrame(frame)
  }, [presented])

  const shownFooter = frozen ? frozen.footer : placement ? (footer ?? null) : null
  const liveGroups =
    frozen || !placement
      ? []
      : (typeof groups === 'function' ? groups() : groups)
          .map((group) => group.filter(Boolean))
          .filter((group) => group.length > 0)
  const shown: readonly (readonly (ActionSheetAction | ClosedPullDownMenuItem)[])[] =
    frozen?.groups ?? liveGroups

  const panelRef = useRef<unknown>(null)
  const press = (action: ActionSheetAction) => {
    if (action.closeBeforePress) {
      pendingRef.current = action.onPress
      // Its likeness fades instead, so the menu is gone at once and the action comes in with the fade.
      if (fadeOutLikeness(panelRef.current)) {
        setPresented(false)
        setPlacement(null)
      }
      onClose()
      return
    }
    action.onPress()
    if (!action.skipAutoClose) {
      setClosedOn({ groups: freezeMenuGroups(liveGroups), footer: shownFooter })
      onClose()
    }
  }

  // The page's Back (Android, the iOS edge swipe) closes the menu before the screen under it.
  useBackClaim(
    visible
      ? () => {
          onClose()
          return true
        }
      : null
  )
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const inWindowNodeRef = useRef<HTMLElement | null>(null)
  const inWindowRef = useCallback(
    (node: unknown) => {
      inWindowNodeRef.current =
        typeof HTMLElement !== 'undefined' && node instanceof HTMLElement ? node : null
      keepsKeyboard(node)
    },
    [keepsKeyboard]
  )
  // Covered by another screen, the menu must leave that screen its Tab and Escape.
  const front = useContext(RouteBackActiveContext)
  useInWindowMenuFocusTrap(
    visible && front && keyboardInset !== undefined,
    inWindowNodeRef,
    onClose
  )
  const content = (
    <>
      <Pressable
        style={styles.outside}
        onPress={onClose}
        disabled={!visible}
        accessibilityRole="button"
        accessibilityLabel={t('components.pullDownMenu.close', 'Close menu')}
      />
      {placement ? (
        <PullDownMenuPanel nodeRef={panelRef} visible={visible} placement={placement} align={align}>
          <View style={styles.menuClip}>
            <ScrollView
              bounces={false}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="always"
            >
              {shown.map((group, groupIndex) => (
                <View
                  key={groupIndex}
                  style={
                    groupIndex > 0 &&
                    // Two single items read as one list: a hairline, not the band.
                    (group.length === 1 && shown[groupIndex - 1].length === 1
                      ? styles.itemDivider
                      : styles.groupGap)
                  }
                >
                  {group.map((action, index) => (
                    <PullDownMenuRow
                      key={action.id ?? action.label}
                      action={action}
                      divided={index > 0}
                      disabled={!visible}
                      wrapLabels={wrapLabels}
                      stacked={stacked}
                      onPress={'onPress' in action ? () => press(action) : undefined}
                    />
                  ))}
                </View>
              ))}
              {shownFooter ? (
                <View style={[styles.footer, shown.length > 0 && styles.footerDivider]}>
                  <Text style={styles.footerText} numberOfLines={1} accessibilityRole="text">
                    {shownFooter}
                  </Text>
                </View>
              ) : null}
            </ScrollView>
          </View>
        </PullDownMenuPanel>
      ) : null}
    </>
  )
  if (keyboardInset !== undefined) {
    return presented ? (
      <View
        ref={inWindowRef}
        style={styles.inWindow}
        role="dialog"
        accessibilityViewIsModal
        aria-modal
      >
        {content}
      </View>
    ) : null
  }
  return (
    <RouteModal visible={presented} transparent animationType="none" onRequestClose={onClose}>
      {content}
    </RouteModal>
  )
}

function PullDownMenuRow({
  action,
  divided,
  disabled,
  wrapLabels,
  stacked,
  onPress
}: {
  action: ActionSheetAction | ClosedPullDownMenuItem
  divided: boolean
  disabled: boolean
  wrapLabels: boolean
  stacked: boolean
  onPress: (() => void) | undefined
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const largerText = useSystemTextScale() > 1
  const pressReadAhead = usePressReadAhead(action.readAhead)
  const Icon = action.icon
  const tint = action.destructive ? colors.statusRed : colors.textPrimary
  const check = action.checked ? <Check size={17} color={tint} strokeWidth={2.2} /> : null
  const icon =
    'renderedIcon' in action
      ? action.renderedIcon
      : 'renderIcon' in action && action.renderIcon
        ? action.renderIcon()
        : Icon && <Icon size={17} color={tint} strokeWidth={2} />
  const trailing = check ?? (stacked ? null : icon)
  return (
    <Pressable
      disabled={disabled || action.disabled || action.loading}
      {...pressReadAhead}
      onPress={onPress}
      accessibilityRole="menuitem"
      accessibilityLabel={action.status ? `${action.label}, ${action.status}` : action.label}
      accessibilityHint={action.hint}
      accessibilityState={action.checked === undefined ? undefined : { checked: action.checked }}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.item,
            (stacked || largerText) && styles.itemPadded,
            divided && styles.itemDivider,
            pressFeedbackStyle('row', pressed, {
              fill: colors.translucentFill,
              reduceMotion
            }),
            action.disabled && styles.itemDisabled
          ]}
        >
          {stacked && icon ? <View style={styles.fixedIcon}>{icon}</View> : null}
          <View style={[styles.labelBlock, stacked && styles.labelBlockStacked]}>
            <Text
              style={[styles.label, wrapLabels && styles.labelWrapped, { color: tint }]}
              numberOfLines={wrapLabels ? undefined : stacked || largerText ? 2 : 1}
            >
              {action.label}
            </Text>
            {stacked && action.status ? (
              <Text style={styles.statusUnder} numberOfLines={1} ellipsizeMode="middle">
                {action.status}
              </Text>
            ) : null}
            {/* No tooltips on a phone: a disabled item says why, a destructive one what it replaces. */}
            {(action.disabled || action.destructive) && action.hint ? (
              <Text style={styles.hint} numberOfLines={2}>
                {action.hint}
              </Text>
            ) : null}
          </View>
          {!stacked && action.status ? (
            <Text style={styles.status} numberOfLines={1}>
              {action.status}
            </Text>
          ) : null}
          {trailing ? <View style={styles.fixedIcon}>{trailing}</View> : null}
        </MotionView>
      )}
    </Pressable>
  )
}

// Mounted only while placed, so a closed menu in every row of a list carries no motion state.
function PullDownMenuPanel({
  nodeRef,
  visible,
  placement,
  align,
  children
}: {
  nodeRef: RefObject<unknown>
  visible: boolean
  placement: PullDownMenuPlacement
  align: PullDownMenuProps['align']
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  // Drawn small and clear first, then grows: its motion needs a drawn element to start from.
  const [drawn, setDrawn] = useState(false)
  const open = visible && drawn
  const fade = useMotionState(
    { opacity: open ? 1 : 0 },
    { duration: open ? menuOpen.opacityMs : menuClose.opacityMs, curve: EASE_OUT }
  )
  const grow = useMotionState(
    { scale: open ? 1 : visible ? menuOpen.fromScale : menuClose.toScale },
    { duration: open ? menuOpen.scaleMs : menuClose.opacityMs, curve: EASE_OUT }
  )
  const fadeRef = fade.ref
  const outerRef = useCallback(
    (node: unknown) => {
      fadeRef(node)
      nodeRef.current = node
      setDrawn(node != null)
    },
    [fadeRef, nodeRef]
  )
  return (
    <MotionView ref={outerRef} style={[styles.placed, placement, fade.style]}>
      <MotionView
        ref={grow.ref}
        style={[
          styles.menu,
          { maxHeight: placement.maxHeight },
          // Grows out of the button it hangs from rather than from its own middle.
          {
            transformOrigin: `${'top' in placement ? 'top' : 'bottom'} ${align === 'center' ? 'center' : align === 'start' ? 'left' : 'right'}`
          },
          grow.style
        ]}
        accessibilityRole="menu"
      >
        {children}
      </MotionView>
    </MotionView>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  placed: { position: 'absolute' },
  // As a sheet's backdrop: focused as the menu opens, with no ring around the whole screen.
  outside: { ...StyleSheet.absoluteFill, outlineStyle: 'solid', outlineWidth: 0 },
  // Above any sheet sharing the window.
  inWindow: { ...StyleSheet.absoluteFill, zIndex: 1200, elevation: 1200 },
  // Casts the shadow without overflow: 'hidden', which clips CALayer shadows on iOS.
  menu: {
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    shadowColor: '#000',
    shadowOpacity: scheme === 'dark' ? 0.45 : 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12
  },
  // Clips pressed-row highlights and scroll content to the continuous rounded border.
  menuClip: {
    flexShrink: 1,
    borderRadius: radii.surface,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.floatingCardBorder
  },
  groupGap: {
    borderTopWidth: spacing.xsm,
    borderTopColor: colors.sheetSurface
  },
  footer: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  footerDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  },
  footerText: {
    ...type.sectionHeader,
    color: colors.textSecondary
  },
  item: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg
  },
  itemPadded: { paddingVertical: spacing.sm },
  itemDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  },
  itemDisabled: {
    opacity: 0.4
  },
  // Beside a long label the page would shrink it to a dot.
  fixedIcon: { flexShrink: 0 },
  labelBlock: {
    flexShrink: 1,
    gap: 2
  },
  labelBlockStacked: { flexGrow: 1 },
  label: {
    ...type.rowTitle,
    flexShrink: 1
  },
  labelWrapped: { paddingVertical: spacing.sm },
  hint: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  statusUnder: {
    ...type.meta,
    color: colors.textSecondary
  },
  status: {
    maxWidth: '45%',
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontVariant: ['tabular-nums']
  }
}))
