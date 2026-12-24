import { useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  Platform,
  View,
  useWindowDimensions,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { composerInputStylesSheet } from '../components/composer-input/composer-input-styles'
import { TerminalMessageField } from '../terminal/session/input-controls/TerminalMessageField'
import { TerminalInputModeButton } from '../terminal/session/accessory-keys/TerminalInputModeButton'
import { TextField } from '../components/composer-input/TextField'
import { MobileTerminalLiveInputStatus } from '../terminal/session/input-controls/MobileTerminalLiveInputStatus'
import {
  MobileTerminalInputActions,
  MobileTerminalKeyboardToggle,
  MobileTerminalLeadingButton
} from '../terminal/session/input-controls/MobileTerminalInputActions'
import { MobileSessionAccessoryKeys } from '../terminal/session/accessory-keys/MobileSessionAccessoryKeys'
import { MobileTerminalMoreKeysSheet } from '../terminal/session/accessory-keys/MobileTerminalMoreKeysSheet'
import { sessionCommandDockShown } from './mobile-session-command-dock-shown'
import { useSessionTerminalKeyRail } from '../terminal/session/accessory-keys/use-session-terminal-key-rail'
import { terminalDockStylesSheet } from '../terminal/session/accessory-keys/terminal-dock-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { SHEET_CURVE } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileSessionController } from './use-mobile-session-controller'
import { useMobileSessionKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { useLiveInputCaptureText } from '../terminal/session/input-controls/live-input-capture'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import { useTerminalInInstalledApp } from '../terminal/session/accessory-keys/terminal-in-installed-app'
import { usePhoneDockExpansion } from '../terminal/session/accessory-keys/use-phone-dock-expansion'

// Native iOS reports the lift as the keyboard starts its 250 ms move; Android and the page (even on an iPhone) report it once it has landed.
const IOS_KEYBOARD_MOTION_MS = 250

// The key row above the input: Keys types straight into the terminal, Message writes a line and sends it.
export function MobileSessionCommandDock({
  controller,
  terminalHeight,
  onOverlapChange
}: {
  controller: MobileSessionController
  terminalHeight: number
  /** How far the open keys reach up over the terminal, which lifts its output like the keyboard. */
  onOverlapChange?: (overlap: number) => void
}) {
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const dockStyles = useThemedStyles(terminalDockStylesSheet)
  const rail = useSessionTerminalKeyRail(controller)
  const live = useContext(MobileDictationLiveContext)
  const keyboardLift = useMobileSessionKeyboardLift(controller.dockBottomInset)
  // Ride the keyboard's curve instead of jumping to where it will stop.
  const lift = useSharedValue(keyboardLift)
  useEffect(() => {
    lift.value = withTiming(keyboardLift, {
      duration: Platform.OS === 'ios' ? IOS_KEYBOARD_MOTION_MS : 0,
      easing: Easing.bezier(...SHEET_CURVE)
    })
  }, [keyboardLift, lift])
  // The page build has no worklet plugin, so the style names what it reads.
  const liftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.value }] }), [lift])
  // The field's ✕, which the held mic may be released over.
  const dictationCancelRef = useRef<HostInstance>(null)
  const messageDictationCancelRef = useRef<HostInstance>(null)
  // The mic and attach buttons keep the field focused, like the key row: a closing keyboard ends a held mic.
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // The installed app on a phone-class window gets the fixed bar (its sessions run as the page in
  // its WebView, so Platform.OS is 'web' there); tablets keep the scrolling row.
  const windowSize = useWindowDimensions()
  const phoneBar =
    useTerminalInInstalledApp() &&
    !getResponsiveLayoutMetrics(windowSize.width, windowSize.height).isTabletLayout
  const { insets, liveInputHiddenRef } = controller
  const dockShown = sessionCommandDockShown(controller)
  const phoneDock = phoneBar && !rail.keysInRail
  useLayoutEffect(() => {
    liveInputHiddenRef.current = dockShown && phoneDock && !controller.terminalMessageMode
    return () => {
      liveInputHiddenRef.current = false
    }
  }, [controller.terminalMessageMode, dockShown, liveInputHiddenRef, phoneDock])
  const expansion = usePhoneDockExpansion({
    controller,
    enabled: phoneDock,
    terminalHeight,
    width: windowSize.width - insets.left - insets.right,
    keyboardLift
  })
  const overlap = expansion.height ?? 0
  useLayoutEffect(() => {
    onOverlapChange?.(overlap)
  }, [onOverlapChange, overlap])
  const {
    dictationMode,
    dictationEnabled,
    canSend,
    dictation,
    liveDictationText,
    cancelDictation,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut,
    isAttaching,
    isAttachmentBusy,
    attachImage,
    terminalMessageMode,
    liveInputRef,
    messageInputRef,
    messageDictationText
  } = controller
  useLayoutEffect(() => {
    // Switching to a terminal in the other mode moves the keyboard to the field that is shown.
    const hidden = terminalMessageMode ? liveInputRef : messageInputRef
    if (hidden?.current?.isFocused()) {
      const visible = terminalMessageMode ? messageInputRef : liveInputRef
      visible?.current?.focus()
    }
  }, [liveInputRef, messageInputRef, terminalMessageMode])
  if (!dockShown) {
    return null
  }
  const dictating =
    dictation.isStarting ||
    dictation.isRecording ||
    dictation.isProcessing ||
    live?.failureReason != null
  const liveStatus = (
    <MobileTerminalLiveInputStatus
      dictation={dictation}
      cancelRef={dictationCancelRef}
      dictationMode={dictationMode}
      heard={liveDictationText}
      isAttaching={isAttaching}
    />
  )
  const mic = (buttonStyle: StyleProp<ViewStyle>, cancelRef = dictationCancelRef) => (
    <MobileTerminalInputActions
      canSend={canSend}
      dictation={dictation}
      dictationMode={dictationMode}
      dictationEnabled={dictationEnabled}
      buttonStyle={buttonStyle}
      dictationCancelRef={cancelRef}
      disabledButtonStyle={inputStyles.disabled}
      onDictationToggle={handleDictationToggle}
      onDictationPressIn={handleDictationPressIn}
      onDictationPressOut={handleDictationPressOut}
      onDictationCancel={cancelDictation}
    />
  )
  const leading = (
    <>
      <MobileTerminalLeadingButton
        canSend={canSend && !isAttachmentBusy}
        isAttaching={isAttaching}
        keyboardUp={keyboardLift > 0}
        dictating={dictating}
        buttonStyle={inputStyles.controlButton}
        disabledButtonStyle={inputStyles.disabled}
        onAttachImage={() => void attachImage('library')}
        onAttachFile={() => void attachImage('files')}
        onDismissKeyboard={controller.dismissSoftwareKeyboard}
      />
      {phoneBar && !rail.keysInRail ? (
        <TerminalInputModeButton controller={controller} iconOnly />
      ) : null}
    </>
  )
  const shown = (visible: boolean) => ({
    style: visible ? undefined : dockStyles.hiddenField,
    pointerEvents: visible ? ('auto' as const) : ('none' as const),
    'aria-hidden': !visible,
    accessibilityElementsHidden: !visible,
    importantForAccessibility: visible ? ('auto' as const) : ('no-hide-descendants' as const)
  })
  const liveField = (
    <LiveInputField
      controller={controller}
      hidden={Boolean(terminalMessageMode)}
      onFocus={expansion.cancelAwait}
      trailing={phoneDock || terminalMessageMode ? null : liveStatus}
    />
  )
  return (
    <Animated.View
      // The open keys sit in the dock but take no room from the terminal above it, so opening them
      // never resizes the terminal; they cover its bottom rows, which lift into view like the keyboard.
      style={[
        dockStyles.dock,
        { paddingBottom: insets.bottom, marginTop: -overlap },
        phoneDock && { paddingLeft: insets.left, paddingRight: insets.right },
        liftStyle
      ]}
    >
      {(!phoneDock || expansion.sheetScope !== null) && (
        <MobileTerminalMoreKeysSheet
          key={phoneDock ? expansion.sheetScope : 'row-or-rail'}
          controller={controller}
          visible={phoneDock ? expansion.sheetVisible : rail.moreKeysVisible}
          besideRail={rail.keysInRail}
          phoneBar={phoneBar}
          onClose={phoneDock ? expansion.collapse : rail.closeMoreKeys}
        />
      )}
      {rail.keysInRail ? null : (
        <MobileSessionAccessoryKeys
          controller={controller}
          variant={phoneBar ? 'phoneBar' : 'row'}
          onMoreKeys={phoneBar ? expansion.toggle : rail.openMoreKeys}
          dockHeight={expansion.height}
          onCollapseDock={expansion.collapse}
          toolbar={
            phoneDock
              ? {
                  trailing: (
                    <View ref={keepsKeyboard} style={dockStyles.toolbarTrailing}>
                      <TerminalInputModeButton controller={controller} iconOnly />
                      {mic(inputStyles.ghostButton)}
                      <MobileTerminalKeyboardToggle
                        canSend={canSend}
                        keyboardUp={keyboardLift > 0}
                        buttonStyle={inputStyles.ghostButton}
                        disabledButtonStyle={inputStyles.disabled}
                        onShowKeyboard={controller.focusLiveInput}
                        onDismissKeyboard={controller.dismissSoftwareKeyboard}
                      />
                    </View>
                  ),
                  status: liveStatus,
                  statusShown: dictating || isAttaching,
                  width: windowSize.width - insets.left - insets.right,
                  maxPadBottom: terminalHeight
                }
              : undefined
          }
        />
      )}
      <View ref={keepsKeyboard}>
        {phoneDock ? (
          // The field still takes every keystroke and IME composition; the toolbar replaces its face.
          <View
            style={dockStyles.hiddenLiveField}
            pointerEvents="none"
            accessibilityElementsHidden={Boolean(terminalMessageMode)}
            importantForAccessibility={terminalMessageMode ? 'no-hide-descendants' : 'auto'}
          >
            {liveField}
          </View>
        ) : (
          <View {...shown(!terminalMessageMode)}>
            <View style={dockStyles.inputBar}>
              {terminalMessageMode ? null : leading}
              {liveField}
              {terminalMessageMode ? null : mic(inputStyles.controlButton)}
            </View>
          </View>
        )}
        <View {...shown(Boolean(terminalMessageMode))}>
          <TerminalMessageField
            controller={controller}
            actions={
              terminalMessageMode ? mic(inputStyles.controlButton, messageDictationCancelRef) : null
            }
            leading={terminalMessageMode ? leading : null}
            status={
              terminalMessageMode ? (
                <MobileTerminalLiveInputStatus
                  dictation={dictation}
                  cancelRef={messageDictationCancelRef}
                  dictationMode={dictationMode}
                  heard={messageDictationText}
                  isAttaching={isAttaching}
                />
              ) : null
            }
          />
        </View>
      </View>
    </Animated.View>
  )
}

// Only this field reads the typed text, so a keystroke re-renders it and not the dock or session.
function LiveInputField({
  controller,
  hidden,
  onFocus,
  trailing
}: {
  controller: MobileSessionController
  hidden: boolean
  onFocus: () => void
  trailing: ReactNode
}) {
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  const {
    liveInputCapture,
    handleLiveInputChange,
    handleLiveInputKeyPress,
    bindLiveInputField,
    liveInputRef,
    submitLiveInput,
    canSend,
    dockKeys
  } = controller
  const text = useLiveInputCaptureText(liveInputCapture)
  return (
    <TextField
      inputRef={bindLiveInputField}
      // The chat field's face for the placeholder and the line too: switching faces on the first
      // character would land mid-composition for an IME.
      style={inputStyles.pillField}
      trailing={trailing}
      value={text}
      onFocus={onFocus}
      onChange={(event) => {
        // A held Shift, Ctrl or Alt on the key row or the Duo rail turns the next typed letter into a combo.
        if (!dockKeys.interceptTypedCharacter(text, event.nativeEvent.text, liveInputRef)) {
          handleLiveInputChange(event)
        }
      }}
      onKeyPress={handleLiveInputKeyPress}
      onSubmitEditing={submitLiveInput}
      placeholder={t('session.commandDock.typeIntoTerminal', 'Type into terminal')}
      accessibilityLabel={t('session.commandDock.liveInputLabel', 'Live terminal input')}
      accessibilityHint={t(
        'session.commandDock.liveInputHint',
        'Typed text is sent directly to the active terminal'
      )}
      showSoftInputOnFocus
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      smartInsertDelete={false}
      // Why: iOS textContentType overrides autoComplete and can narrow the keyboard; keep IME switching available.
      autoComplete="off"
      // Why: ASCII-only keyboard types hide non-Latin IMEs.
      keyboardType="default"
      returnKeyType="default"
      blurOnSubmit={false}
      editable={canSend}
      tabIndex={hidden ? -1 : 0}
      importantForAutofill="no"
    />
  )
}
