import { GlassPressable } from '../../components/controls/GlassPressable'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { glassSurface } from '../../components/glass/glass-surface'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useEffect, useRef, useState, type ComponentType, type Ref, type RefObject } from 'react'
import {
  Keyboard as SoftKeyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type HostInstance,
  type TextInputInstance
} from 'react-native'
import { ChevronLeft, Ellipsis, Keyboard, Lock, RotateCw, X } from 'lucide-react-native'
import { MotionView } from '../../components/motion/css-transition'
import { useKeyboardFollow, useRaisedByKeyboard } from '../../components/motion/keyboard-follow'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostOs } from '../../platform/host-os'
import { feedback, radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { TextField } from '../../components/composer-input/TextField'
import { COMPOSER_TEXT_SIZE } from '../../components/composer-input/composer-input-styles'
import { DIM_FADE } from '../../components/motion/dim-fade'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { mobileBrowserAddressLabel } from './browser-url'
import { MobileBrowserLoadProgress } from './MobileBrowserLoadProgress'

// BottomSearchBar's 44 pt round buttons and pill, docked under the page instead of floating over a list.
const BAR_CONTROL_SIZE = 44

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type Props = {
  /** The sign-in sheet's page: only the keyboard, no address or page buttons. */
  bare: boolean
  url: string
  canGoBack: boolean
  loading: boolean
  loadFailed: boolean
  bottomInset: number
  keyboardLift: number
  controlsDisabled: boolean
  addressValue: string
  addressFocused: boolean
  setAddressValue: (value: string) => void
  setAddressFocused: (focused: boolean) => void
  /** A blank tab has nothing to show yet, so the address takes focus once it can be typed in. */
  focusWhenReady: boolean
  navigateToAddress: (address: string) => void
  showStop: boolean
  stopPage: () => void
  reloadPage: () => void
  goBack: () => void
  /** Leaves the browser for the tab shown before it, keeping this tab and its page. */
  onDismiss?: () => void
  /** Focuses the page's typing field; runs inside the tap so iOS raises the keyboard. */
  onKeyboard: () => void
  menuGroups: readonly (readonly ActionSheetAction[])[]
}

/** Safari's bottom bar in the app's controls: back, the site with the keyboard and reload inside it, and ⋯. */
export function MobileBrowserBottomBar(props: Props) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const menuAnchor = useRef<HostInstance>(null)
  const addressInputRef = useRef<TextInputInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Cancel stays until the bar has come down: iOS's late click at the tapped spot would otherwise open ⋯.
  const [editing, setEditing] = useState(false)
  const raised = useRaisedByKeyboard(props.keyboardLift > 0)
  if (props.addressFocused && !editing) {
    setEditing(true)
  } else if (!props.addressFocused && !raised && editing) {
    setEditing(false)
  }
  const keyboard: BarButtonSpec = {
    icon: Keyboard,
    accessibilityLabel: t('browser.bottomBar.typeOnPage', 'Type on page'),
    onPress: props.onKeyboard,
    disabled: props.controlsDisabled
  }
  // Editing the address rides the keyboard, as the session's other docks do.
  const follow = useKeyboardFollow(
    editing && props.keyboardLift > 0 ? props.keyboardLift + spacing.sm : 0
  )
  return (
    <MotionView
      style={[styles.bar, { paddingBottom: Math.max(props.bottomInset, spacing.sm) }, follow]}
    >
      {props.bare ? (
        <View style={[styles.row, styles.rowEnd]}>
          <BarButton button={keyboard} />
        </View>
      ) : (
        <View style={styles.row}>
          {!editing && props.onDismiss ? (
            <GlassPressable
              onPress={props.onDismiss}
              accessibilityRole="button"
              accessibilityLabel={t('common.done', 'Done')}
              style={(pressed) => [
                styles.doneButton,
                pressFeedbackStyle('glass', pressed, {
                  fill: colors.translucentFill,
                  reduceMotion
                })
              ]}
            >
              <Text style={styles.doneText}>{t('common.done', 'Done')}</Text>
            </GlassPressable>
          ) : null}
          {!editing && props.canGoBack ? (
            <BarButton
              button={{
                icon: ChevronLeft,
                accessibilityLabel: t('common.back', 'Back'),
                onPress: props.goBack,
                disabled: props.controlsDisabled
              }}
            />
          ) : null}
          <AddressPill {...props} inputRef={addressInputRef} />
          {editing ? (
            <BarButton
              button={{
                icon: X,
                accessibilityLabel: t('common.cancel', 'Cancel'),
                onPress: () => {
                  addressInputRef.current?.blur()
                  SoftKeyboard.dismiss()
                }
              }}
            />
          ) : (
            <BarButton
              ref={menuAnchor}
              button={{
                icon: Ellipsis,
                accessibilityLabel: t('browser.bottomBar.more', 'More'),
                onPress: () => setMenuOpen(true)
              }}
            />
          )}
        </View>
      )}
      <PullDownMenu
        visible={menuOpen}
        anchorRef={menuAnchor}
        groups={props.menuGroups}
        onClose={() => setMenuOpen(false)}
      />
    </MotionView>
  )
}

/** The address field; reading, it shows just the site, centred, with the keyboard and reload at its ends. */
function AddressPill({
  url,
  loading,
  loadFailed,
  controlsDisabled,
  addressValue,
  addressFocused,
  setAddressValue,
  setAddressFocused,
  navigateToAddress,
  showStop,
  stopPage,
  reloadPage,
  onKeyboard,
  focusWhenReady,
  inputRef
}: Props & { inputRef: RefObject<TextInputInstance | null> }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const focusedOnceRef = useRef(false)
  useEffect(() => {
    if (focusWhenReady && !controlsDisabled && !focusedOnceRef.current) {
      focusedOnceRef.current = true
      inputRef.current?.focus()
    }
  }, [focusWhenReady, controlsDisabled, inputRef])
  const label = mobileBrowserAddressLabel(url)
  const placeholder = t('browser.bottomBar.addressPlaceholder', 'Search or enter address')
  const ReloadIcon = showStop ? X : RotateCw
  return (
    <View style={styles.pill}>
      <TextField
        inputRef={inputRef}
        style={[styles.pillField, !addressFocused && styles.pillFieldReading]}
        value={addressValue}
        onChangeText={setAddressValue}
        onFocus={() => setAddressFocused(true)}
        onBlur={() => setAddressFocused(false)}
        onSubmitEditing={(event) => navigateToAddress(event.nativeEvent.text)}
        selectTextOnFocus
        selection={addressFocused ? undefined : { start: 0, end: 0 }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={Platform.OS === 'ios' ? 'url' : 'default'}
        // Android WebView ignores enterkeyhint on type=url and moves focus to the page input.
        inputMode={Platform.OS === 'web' && hostOs() !== 'android' ? 'url' : undefined}
        numberOfLines={1}
        returnKeyType="go"
        placeholder={placeholder}
        accessibilityLabel={t('browser.bottomBar.address', 'Address')}
        // A dropped link must not take the field from someone typing in it.
        editable={addressFocused || !controlsDisabled}
      />
      {addressFocused ? null : (
        <>
          <View pointerEvents="none" style={styles.pillLabel}>
            {label?.secure ? <Lock size={12} color={colors.textMuted} strokeWidth={2.4} /> : null}
            <Text
              style={[styles.pillText, !label && styles.pillPlaceholder]}
              numberOfLines={1}
              ellipsizeMode={label?.file ? 'middle' : 'tail'}
            >
              {label?.text ?? placeholder}
            </Text>
          </View>
          <Pressable
            style={({ pressed }) => [
              styles.pillSlot,
              styles.pillSlotStart,
              pressed && styles.pressed,
              controlsDisabled && styles.disabled
            ]}
            disabled={controlsDisabled}
            onPress={onKeyboard}
            accessibilityRole="button"
            accessibilityLabel={t('browser.bottomBar.typeOnPage', 'Type on page')}
          >
            <Keyboard size={18} color={colors.textSecondary} strokeWidth={2} />
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.pillSlot,
              styles.pillSlotEnd,
              pressed && styles.pressed,
              controlsDisabled && styles.disabled
            ]}
            disabled={controlsDisabled}
            onPress={showStop ? stopPage : reloadPage}
            accessibilityRole="button"
            accessibilityLabel={
              showStop ? t('browser.paneView.stop', 'Stop') : t('browser.paneView.reload', 'Reload')
            }
          >
            <ReloadIcon size={16} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
        </>
      )}
      <MobileBrowserLoadProgress loading={loading} failed={loadFailed} />
    </View>
  )
}

type BarButtonSpec = {
  icon: ComponentType<IconProps>
  accessibilityLabel: string
  onPress: () => void
  disabled?: boolean
}

function BarButton({ button, ref }: { button: BarButtonSpec; ref?: Ref<HostInstance> }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  const { icon: Icon } = button
  return (
    <GlassPressable
      ref={ref}
      collapsable={false}
      onPress={button.onPress}
      disabled={button.disabled}
      accessibilityRole="button"
      accessibilityLabel={button.accessibilityLabel}
      accessibilityState={{ disabled: button.disabled === true }}
      style={(pressed) => [
        styles.button,
        pressFeedbackStyle('glass', pressed, { fill: colors.translucentFill, reduceMotion }),
        button.disabled && styles.disabled
      ]}
    >
      <Icon size={20} color={colors.textPrimary} strokeWidth={2.2} />
    </GlassPressable>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  bar: {
    zIndex: 20,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.chatCanvas
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  rowEnd: {
    justifyContent: 'flex-end'
  },
  doneButton: {
    height: BAR_CONTROL_SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    ...glassSurface('bar', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  },
  doneText: {
    color: colors.textPrimary,
    fontSize: COMPOSER_TEXT_SIZE,
    fontWeight: '600'
  },
  button: {
    width: BAR_CONTROL_SIZE,
    height: BAR_CONTROL_SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    ...glassSurface('bar', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity,
    ...DIM_FADE
  },
  pill: {
    flex: 1,
    minWidth: 0,
    height: BAR_CONTROL_SIZE
  },
  pillField: {
    height: BAR_CONTROL_SIZE,
    minHeight: BAR_CONTROL_SIZE,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.lg
  },
  pillFieldReading: {
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  },
  // Covers the field's own text; the keyboard and reload slots sit over it at each end.
  pillLabel: {
    ...StyleSheet.absoluteFill,
    margin: StyleSheet.hairlineWidth,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: BAR_CONTROL_SIZE
  },
  pillText: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: COMPOSER_TEXT_SIZE,
    fontWeight: '500'
  },
  pillPlaceholder: {
    color: colors.textMuted,
    fontWeight: '400'
  },
  pillSlot: {
    position: 'absolute',
    top: 0,
    width: BAR_CONTROL_SIZE,
    height: BAR_CONTROL_SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pillSlotStart: { left: 0 },
  pillSlotEnd: { right: 0 }
}))
