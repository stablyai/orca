import { useEffect, useRef, useState, type Ref, type RefObject } from 'react'
import {
  Keyboard as SoftKeyboard,
  Platform,
  StyleSheet,
  type HostInstance,
  type TextInputInstance
} from 'react-native'
import { ChevronLeft, Ellipsis, Keyboard, Lock, RotateCw, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { IconButton } from '../../ui/components/IconButton'
import { Menu } from '../../ui/components/Menu'
import { Text } from '../../ui/components/Text'
import { Icon, type UiIcon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, TextInput, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { mobileBrowserAddressLabel } from './browser-url'
import { MobileBrowserLoadProgress } from './MobileBrowserLoadProgress'

// Paper's bottom toolbar: 44 tonal buttons around a SearchField-style capsule, 8 apart, inset 16.
const BAR_GAP = 8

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
  navigateToAddress: () => void
  showStop: boolean
  stopPage: () => void
  reloadPage: () => void
  goBack: () => void
  /** Focuses the page's typing field; runs inside the tap so iOS raises the keyboard. */
  onKeyboard: () => void
  menuGroups: readonly (readonly ActionSheetAction[])[]
}

/** Safari's bottom bar in the app's controls: back, the site with the keyboard and reload inside it, and ⋯. */
export function MobileBrowserBottomBar(props: Props) {
  const t = useMobileTranslation()
  const menuAnchor = useRef<HostInstance>(null)
  const addressInputRef = useRef<TextInputInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Cancel stays until the keyboard is down: iOS's late click at the tapped spot would otherwise open ⋯.
  const [editing, setEditing] = useState(false)
  if (props.addressFocused && !editing) {
    setEditing(true)
  } else if (!props.addressFocused && props.keyboardLift === 0 && editing) {
    setEditing(false)
  }
  const keyboard: BarButtonSpec = {
    icon: Keyboard,
    accessibilityLabel: t('browser.bottomBar.typeOnPage', 'Type on page'),
    onPress: props.onKeyboard,
    disabled: props.controlsDisabled
  }
  return (
    <View
      className="z-20 border-t-separator bg-background px-4 pt-2"
      style={[
        { borderTopWidth: StyleSheet.hairlineWidth },
        { paddingBottom: Math.max(props.bottomInset, BAR_GAP) },
        // Editing the address rides the keyboard, as the session's other docks do.
        editing && props.keyboardLift > 0
          ? { transform: [{ translateY: -props.keyboardLift - BAR_GAP }] }
          : null
      ]}
    >
      {props.bare ? (
        <View className="flex-row items-center justify-end gap-2">
          <BarButton button={keyboard} />
        </View>
      ) : (
        <View className="flex-row items-center gap-2">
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
      <Menu
        visible={menuOpen}
        anchorRef={menuAnchor}
        groups={props.menuGroups}
        onClose={() => setMenuOpen(false)}
      />
    </View>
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const focusedOnceRef = useRef(false)
  useEffect(() => {
    if (focusWhenReady && !controlsDisabled && !focusedOnceRef.current) {
      focusedOnceRef.current = true
      inputRef.current?.focus()
    }
  }, [focusWhenReady, controlsDisabled, inputRef])
  const label = mobileBrowserAddressLabel(url)
  const ReloadIcon = showStop ? X : RotateCw
  return (
    <View className="h-11 min-w-0 flex-1">
      <TextInput
        ref={inputRef}
        // Reading, the field's own text hides under the centred site label.
        className={cn(
          'h-11 rounded-full bg-fill px-4 text-body',
          addressFocused ? 'text-foreground' : 'text-transparent'
        )}
        placeholderTextColor={colors.faintForeground}
        selectionColor={colors.brand}
        cursorColor={colors.brand}
        value={addressValue}
        onChangeText={setAddressValue}
        onFocus={() => setAddressFocused(true)}
        onBlur={() => setAddressFocused(false)}
        onSubmitEditing={navigateToAddress}
        selectTextOnFocus
        selection={addressFocused ? undefined : { start: 0, end: 0 }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={Platform.OS === 'ios' ? 'url' : 'default'}
        // Browser reads inputMode, not native keyboardType; keep it undefined on native where it would override URL keyboard.
        inputMode={Platform.OS === 'web' ? 'url' : undefined}
        numberOfLines={1}
        returnKeyType="go"
        placeholder={addressFocused ? t('browser.addressField.urlPlaceholder', 'URL') : undefined}
        accessibilityLabel={t('browser.bottomBar.address', 'Address')}
        editable={!controlsDisabled}
      />
      {addressFocused ? null : (
        <>
          <View
            pointerEvents="none"
            className="absolute inset-0 flex-row items-center justify-center gap-1 px-11"
          >
            {label?.secure ? <Icon icon={Lock} size={16} color={colors.mutedForeground} /> : null}
            <Text
              tone={label ? 'foreground' : 'faint'}
              numberOfLines={1}
              ellipsizeMode={label?.file ? 'middle' : 'tail'}
              className="shrink"
            >
              {label?.text ?? t('browser.bottomBar.addressPlaceholder', 'Search or enter address')}
            </Text>
          </View>
          <PillSlot
            icon={Keyboard}
            edge="start"
            disabled={controlsDisabled}
            onPress={onKeyboard}
            accessibilityLabel={t('browser.bottomBar.typeOnPage', 'Type on page')}
          />
          <PillSlot
            icon={ReloadIcon}
            edge="end"
            disabled={controlsDisabled}
            onPress={showStop ? stopPage : reloadPage}
            accessibilityLabel={
              showStop ? t('browser.paneView.stop', 'Stop') : t('browser.paneView.reload', 'Reload')
            }
          />
        </>
      )}
      <MobileBrowserLoadProgress loading={loading} failed={loadFailed} />
    </View>
  )
}

// A 44 slot at one end of the capsule: a plain icon button, 20 icon in muted.
function PillSlot({
  icon,
  edge,
  disabled,
  onPress,
  accessibilityLabel
}: {
  icon: UiIcon
  edge: 'start' | 'end'
  disabled: boolean
  onPress: () => void
  accessibilityLabel: string
}) {
  const colors = useUiColors()
  return (
    <Pressable
      className={cn('absolute top-0', edge === 'start' ? 'left-0' : 'right-0')}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      {({ pressed }) => (
        <MotionSurface
          className="size-11 items-center justify-center rounded-full"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Icon
            icon={icon}
            size={20}
            color={disabled ? colors.faintForeground : colors.mutedForeground}
          />
        </MotionSurface>
      )}
    </Pressable>
  )
}

type BarButtonSpec = {
  icon: UiIcon
  accessibilityLabel: string
  onPress: () => void
  disabled?: boolean
}

// Paper's tonal IconButton; the wrapper is the ⋯ menu's anchor.
function BarButton({ button, ref }: { button: BarButtonSpec; ref?: Ref<HostInstance> }) {
  return (
    <View ref={ref} collapsable={false}>
      <IconButton
        icon={button.icon}
        variant="tonal"
        accessibilityLabel={button.accessibilityLabel}
        onPress={button.onPress}
        disabled={button.disabled}
      />
    </View>
  )
}
