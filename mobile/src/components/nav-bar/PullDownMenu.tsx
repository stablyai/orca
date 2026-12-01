import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type HostInstance
} from 'react-native'
import { Check } from 'lucide-react-native'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { useBackClaim } from '../../navigation/use-back-claim'
import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../sheets/ActionSheetModal'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { placePullDownMenu, type PullDownMenuPlacement } from './pull-down-menu-placement'

// About 250 ms to rest with a hint of overshoot, like an iOS menu growing out of its button.
const OPEN_SPRING = { stiffness: 420, damping: 32, mass: 1 }
const CLOSE_FADE_MS = 150

type PullDownMenuProps = {
  visible: boolean
  /** The button the menu drops from. */
  anchorRef: RefObject<HostInstance | null>
  /** Groups are separated by a thicker divider, like an iOS menu's sections. */
  groups: readonly (readonly ActionSheetAction[])[]
  onClose: () => void
}

// The iOS pull-down: a small menu dropping from the button that opened it, instead of a sheet from the bottom.
export function PullDownMenu({ visible, anchorRef, groups, onClose }: PullDownMenuProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const window = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const reducedMotion = useReducedMotionEnabled()
  const [placement, setPlacement] = useState<PullDownMenuPlacement | null>(null)
  // The Modal outlives `visible` by the exit fade, so the menu fades out instead of vanishing.
  const [presented, setPresented] = useState(visible)
  if (visible && !presented) {
    setPresented(true)
  }
  const pendingRef = useRef<(() => void) | null>(null)
  const appear = useRef(new Animated.Value(0)).current

  useLayoutEffect(() => {
    if (!visible) {
      return
    }
    anchorRef.current?.measureInWindow((x, y, width, height) => {
      setPlacement(placePullDownMenu({ anchor: { x, y, width, height }, window, insets }))
    })
  }, [anchorRef, visible, window.width, window.height, insets])

  // Keyed on being placed, so a re-placement (rotation, an inset change) moves without re-popping.
  const placed = placement !== null
  useEffect(() => {
    if (!visible || !placed) {
      return
    }
    appear.setValue(0)
    const open =
      reducedMotion === true
        ? Animated.timing(appear, {
            toValue: 1,
            duration: CLOSE_FADE_MS,
            useNativeDriver: Platform.OS !== 'web'
          })
        : Animated.spring(appear, {
            toValue: 1,
            ...OPEN_SPRING,
            useNativeDriver: Platform.OS !== 'web'
          })
    open.start()
    return () => open.stop()
  }, [placed, appear, reducedMotion, visible])

  useEffect(() => {
    if (visible || !presented) {
      return
    }
    const close = Animated.timing(appear, {
      toValue: 0,
      duration: CLOSE_FADE_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: Platform.OS !== 'web'
    })
    close.start(({ finished }) => {
      if (finished) {
        setPresented(false)
        setPlacement(null)
      }
    })
    return () => close.stop()
  }, [appear, presented, visible])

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

  const press = (action: ActionSheetAction) => {
    if (action.closeBeforePress) {
      pendingRef.current = action.onPress
      onClose()
      return
    }
    action.onPress()
    if (!action.skipAutoClose) {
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
  const shown = groups.map((group) => group.filter(Boolean)).filter((group) => group.length > 0)
  return (
    <Modal visible={presented} transparent animationType="none" onRequestClose={onClose}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        disabled={!visible}
        accessibilityLabel={t('components.pullDownMenu.close', 'Close menu')}
      />
      {placement ? (
        <Animated.View
          style={[
            styles.menu,
            placement,
            {
              opacity: appear.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 1],
                extrapolate: 'clamp'
              }),
              // Grows out of the button it hangs from rather than from its own middle.
              transformOrigin: 'top' in placement ? 'top right' : 'bottom right',
              transform: [
                {
                  scale: appear.interpolate({
                    inputRange: [0, 1],
                    outputRange: [reducedMotion === true ? 1 : 0.9, 1]
                  })
                }
              ]
            }
          ]}
          accessibilityRole="menu"
        >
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
                        style={({ pressed }) => [
                          styles.item,
                          index > 0 && styles.itemDivider,
                          pressed && styles.itemPressed,
                          action.disabled && styles.itemDisabled
                        ]}
                        disabled={action.disabled || action.loading}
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
                      </Pressable>
                    )
                  })}
                </View>
              ))}
            </ScrollView>
          </View>
        </Animated.View>
      ) : null}
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  // Outer view casts the shadow without overflow: 'hidden', which clips CALayer shadows on iOS.
  menu: {
    position: 'absolute',
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    shadowColor: '#000',
    shadowOpacity: scheme === 'dark' ? 0.45 : 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 12
  },
  // Inner view clips pressed-row highlights and scroll content to the continuous rounded border.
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
  itemPressed: {
    backgroundColor: colors.translucentFill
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
