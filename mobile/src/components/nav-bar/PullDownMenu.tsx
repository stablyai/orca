import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type HostInstance
} from 'react-native'
import { Check } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useBackClaim } from '../../navigation/use-back-claim'
import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../sheets/ActionSheetModal'
import { useAnnounceModalShown } from '../sheets/modal-shown-signal'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { placePullDownMenu, type PullDownMenuPlacement } from './pull-down-menu-placement'
import { useMotionState } from '../motion/page-motion'
import { MotionView } from '../motion/css-transition'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { MOTION_ROLES } from '../motion/motion-roles'
import { pressFeedbackStyle } from '../controls/press-feedback'

const { menuOpen, menuClose } = MOTION_ROLES

type PullDownMenuGroups = readonly (readonly ActionSheetAction[])[]

type PullDownMenuProps = {
  visible: boolean
  /** The button the menu drops from. */
  anchorRef: RefObject<HostInstance | null>
  /** Groups are separated by a thicker divider, like an iOS menu's sections; a builder runs only while placed. */
  groups: PullDownMenuGroups | (() => PullDownMenuGroups)
  align?: 'end' | 'center'
  onClose: () => void
}

// The iOS pull-down: a small menu dropping from the button that opened it, instead of a sheet from the bottom.
export function PullDownMenu({ visible, anchorRef, groups, align, onClose }: PullDownMenuProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const reduceMotion = useReduceMotion()
  const [placement, setPlacement] = useState<PullDownMenuPlacement | null>(null)
  // The Modal outlives `visible` by the exit fade, so the menu fades out instead of vanishing.
  const [presented, setPresented] = useState(visible)
  if (visible && !presented) {
    setPresented(true)
  }
  useAnnounceModalShown(presented)
  const pendingRef = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    anchorRef.current?.measureInWindow((x, y, width, height) => {
      setPlacement(placePullDownMenu({ anchor: { x, y, width, height }, window, insets, align }))
    })
  }, [anchorRef, visible, window.width, window.height, insets, align])

  // The modal goes once the close has played; reopening mid-close keeps it and grows back from there.
  useEffect(() => {
    if (visible || !presented) {
      return
    }
    const timer = setTimeout(() => {
      setPresented(false)
      setPlacement(null)
    }, menuClose.opacityMs)
    return () => clearTimeout(timer)
  }, [presented, visible])

  // An action that opens its own sheet runs once the menu's modal is gone; iOS can't present over it.
  useEffect(() => {
    if (presented || !pendingRef.current) {
      return
    }
    const run = pendingRef.current
    pendingRef.current = null
    const frame = requestAnimationFrame(run)
    return () => cancelAnimationFrame(frame)
  }, [presented])

  // The rows the user pressed fade out as they were, not rebuilt for what the press changed.
  const [closedOn, setClosedOn] = useState<PullDownMenuGroups | null>(null)
  if (visible && closedOn) {
    setClosedOn(null)
  }
  const shown =
    closedOn ??
    (!placement ? [] : typeof groups === 'function' ? groups() : groups)
      .map((group) => group.filter(Boolean))
      .filter((group) => group.length > 0)

  const press = (action: ActionSheetAction) => {
    if (action.closeBeforePress) {
      pendingRef.current = action.onPress
      onClose()
      return
    }
    action.onPress()
    if (!action.skipAutoClose) {
      setClosedOn(shown)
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
  return (
    <Modal visible={presented} transparent animationType="none" onRequestClose={onClose}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        disabled={!visible}
        accessibilityLabel={t('components.pullDownMenu.close', 'Close menu')}
      />
      {placement ? (
        <PullDownMenuPanel visible={visible} placement={placement} align={align}>
          <View style={styles.menuClip}>
            <ScrollView bounces={false} showsVerticalScrollIndicator={false}>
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
                  {group.map((action, index) => {
                    const Icon = action.icon
                    const tint = action.destructive ? colors.statusRed : colors.textPrimary
                    return (
                      <Pressable
                        key={action.id ?? action.label}
                        disabled={!visible || action.disabled || action.loading}
                        onPress={() => press(action)}
                        accessibilityRole="menuitem"
                        accessibilityLabel={
                          action.status ? `${action.label}, ${action.status}` : action.label
                        }
                        accessibilityHint={action.hint}
                        accessibilityState={
                          action.checked === undefined ? undefined : { checked: action.checked }
                        }
                      >
                        {({ pressed }) => (
                          <MotionView
                            style={[
                              styles.item,
                              index > 0 && styles.itemDivider,
                              pressFeedbackStyle('row', pressed, {
                                fill: colors.translucentFill,
                                reduceMotion
                              }),
                              action.disabled && styles.itemDisabled
                            ]}
                          >
                            <View style={styles.labelBlock}>
                              <Text style={[styles.label, { color: tint }]} numberOfLines={1}>
                                {action.label}
                              </Text>
                              {/* No tooltips on a phone: a disabled item says why, a destructive one what it replaces. */}
                              {(action.disabled || action.destructive) && action.hint ? (
                                <Text style={styles.hint} numberOfLines={2}>
                                  {action.hint}
                                </Text>
                              ) : null}
                            </View>
                            {action.status ? (
                              <Text style={styles.status} numberOfLines={1}>
                                {action.status}
                              </Text>
                            ) : null}
                            {action.checked ? (
                              <Check size={17} color={tint} strokeWidth={2.2} />
                            ) : action.renderIcon ? (
                              action.renderIcon()
                            ) : (
                              Icon && <Icon size={17} color={tint} strokeWidth={2} />
                            )}
                          </MotionView>
                        )}
                      </Pressable>
                    )
                  })}
                </View>
              ))}
            </ScrollView>
          </View>
        </PullDownMenuPanel>
      ) : null}
    </Modal>
  )
}

// Mounted only while placed, so a closed menu in every row of a list carries no motion state.
function PullDownMenuPanel({
  visible,
  placement,
  align,
  children
}: {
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
      setDrawn(node != null)
    },
    [fadeRef]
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
            transformOrigin: `${'top' in placement ? 'top' : 'bottom'} ${align === 'center' ? 'center' : 'right'}`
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
  item: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg
  },
  itemDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  },
  itemDisabled: {
    opacity: 0.4
  },
  labelBlock: {
    flexShrink: 1,
    gap: 2
  },
  label: {
    ...type.rowTitle,
    flexShrink: 1
  },
  hint: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  },
  status: {
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontVariant: ['tabular-nums']
  }
}))
