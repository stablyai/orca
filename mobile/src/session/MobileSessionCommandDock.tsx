import type { MobileSessionGroups } from './mobile-session-groups'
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
import { TextField } from '../components/composer-input/TextField'
import { MobileTerminalLiveInputStatus } from '../terminal/session/input-controls/MobileTerminalLiveInputStatus'
import {
  MobileTerminalInputActions,
  MobileTerminalKeyboardToggle,
  MobileTerminalLeadingButton
} from '../terminal/session/input-controls/MobileTerminalInputActions'
import {
  MobileSessionAccessoryKeys,
  type MobileSessionAccessoryKeysController
} from '../terminal/session/accessory-keys/MobileSessionAccessoryKeys'
import {
  MobileTerminalMoreKeysSheet,
  type MobileTerminalMoreKeysSheetController
} from '../terminal/session/accessory-keys/MobileTerminalMoreKeysSheet'
import {
  sessionCommandDockShown,
  type SessionCommandDockVisibilityState
} from './mobile-session-command-dock-shown'
import {
  useSessionTerminalKeyRail,
  type SessionTerminalKeyRailController
} from '../terminal/session/accessory-keys/use-session-terminal-key-rail'
import { terminalDockStylesSheet } from '../terminal/session/accessory-keys/terminal-dock-styles'
import { useThemedStyles } from '../theme/themed-styles'
import { MobileKeptAccountLine } from './native-chat/input/queued-messages/MobileKeptAccountLine'
import type { MobileKeptPane } from './native-chat/input/queued-messages/use-mobile-kept-chat-account'
import { SHEET_CURVE } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileSessionKeyboardLift } from '../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import { useLiveInputCaptureText } from '../terminal/session/input-controls/live-input-capture'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import { useTerminalInInstalledApp } from '../terminal/session/accessory-keys/terminal-in-installed-app'
import {
  usePhoneDockExpansion,
  type PhoneDockExpansionController
} from '../terminal/session/accessory-keys/use-phone-dock-expansion'

// Native iOS reports the lift as the keyboard starts its 250 ms move; Android and the page (even on an iPhone) report it once it has landed.
const IOS_KEYBOARD_MOTION_MS = 250

export type MobileSessionCommandDockController = Pick<
  MobileSessionGroups,
  | 'screenLayout'
  | 'dictationSettings'
  | 'liveInput'
  | 'dictationControls'
  | 'terminalSend'
  | 'attachments'
  | 'presentation'
> &
  SessionTerminalKeyRailController &
  SessionCommandDockVisibilityState &
  PhoneDockExpansionController &
  MobileTerminalMoreKeysSheetController &
  MobileSessionAccessoryKeysController &
  LiveInputFieldController

// The key row above one live field in the chat composer's pill: every letter typed goes straight to the terminal, shell or agent.
export function MobileSessionCommandDock({
  controller,
  keptPane,
  hostName,
  terminalHeight,
  onOverlapChange
}: {
  controller: MobileSessionCommandDockController
  keptPane: MobileKeptPane
  hostName: string | null
  terminalHeight: number
  /** How far the open keys reach up over the terminal, which lifts its output like the keyboard. */
  onOverlapChange?: (overlap: number) => void
}) {
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const dockStyles = useThemedStyles(terminalDockStylesSheet)
  const rail = useSessionTerminalKeyRail(controller)
  const live = useContext(MobileDictationLiveContext)
  const keyboardLift = useMobileSessionKeyboardLift(controller.presentation.dockBottomInset)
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
  // The mic and attach buttons keep the field focused, like the key row: a closing keyboard ends a held mic.
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // The installed app on a phone-class window gets the fixed bar (its sessions run as the page in
  // its WebView, so Platform.OS is 'web' there); tablets keep the scrolling row.
  const windowSize = useWindowDimensions()
  const phoneBar =
    useTerminalInInstalledApp() &&
    !getResponsiveLayoutMetrics(windowSize.width, windowSize.height).isTabletLayout
  const { insets } = controller.screenLayout
  const { liveInputHiddenRef } = controller.liveInput
  const dockShown = sessionCommandDockShown(controller)
  const phoneDock = phoneBar && !rail.keysInRail
  useLayoutEffect(() => {
    liveInputHiddenRef.current = dockShown && phoneDock
    return () => {
      liveInputHiddenRef.current = false
    }
  }, [dockShown, liveInputHiddenRef, phoneDock])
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
  const { dictationMode, dictationEnabled } = controller.dictationSettings
  const { canSend } = controller.liveInput
  const {
    dictation,
    liveDictationText,
    cancelDictation,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut
  } = controller.dictationControls
  const { isAttaching, isAttachmentBusy, attachImage } = controller.attachments
  const accountLine = keptPane.account && (
    <MobileKeptAccountLine
      account={keptPane.account}
      hostName={hostName}
      place="terminal"
      sending={keptPane.starting}
      onSend={keptPane.start}
    />
  )
  if (!dockShown) {
    // A terminal that did not start has no keys, only what is wrong with it.
    return (
      accountLine && (
        <View style={[dockStyles.dock, { paddingTop: 0, paddingBottom: insets.bottom }]}>
          {accountLine}
        </View>
      )
    )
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
  const mic = (buttonStyle: StyleProp<ViewStyle>) => (
    <MobileTerminalInputActions
      canSend={canSend}
      dictation={dictation}
      dictationMode={dictationMode}
      dictationEnabled={dictationEnabled}
      buttonStyle={buttonStyle}
      dictationCancelRef={dictationCancelRef}
      disabledButtonStyle={inputStyles.disabled}
      onDictationToggle={handleDictationToggle}
      onDictationPressIn={handleDictationPressIn}
      onDictationPressOut={handleDictationPressOut}
      onDictationCancel={cancelDictation}
    />
  )
  const liveField = (
    <LiveInputField
      controller={controller}
      onFocus={expansion.cancelAwait}
      trailing={phoneDock ? null : liveStatus}
    />
  )
  return (
    <Animated.View
      // The open keys sit in the dock but take no room from the terminal above it, so opening them
      // never resizes the terminal; they cover its bottom rows, which lift into view like the keyboard.
      style={[
        dockStyles.dock,
        { paddingBottom: insets.bottom, marginTop: -overlap },
        accountLine && { paddingTop: 0 },
        phoneDock && { paddingLeft: insets.left, paddingRight: insets.right },
        liftStyle
      ]}
    >
      {accountLine}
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
                      {mic(inputStyles.ghostButton)}
                      <MobileTerminalKeyboardToggle
                        canSend={canSend}
                        keyboardUp={keyboardLift > 0}
                        buttonStyle={inputStyles.ghostButton}
                        disabledButtonStyle={inputStyles.disabled}
                        onShowKeyboard={controller.liveInput.focusLiveInput}
                        onDismissKeyboard={controller.terminalSend.dismissSoftwareKeyboard}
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
      {phoneDock ? (
        // The field still takes every keystroke and IME composition; the toolbar replaces its face.
        <View style={dockStyles.hiddenLiveField} pointerEvents="none">
          {liveField}
        </View>
      ) : (
        <View ref={keepsKeyboard} style={dockStyles.inputBar}>
          <MobileTerminalLeadingButton
            canSend={canSend && !isAttachmentBusy}
            isAttaching={isAttaching}
            keyboardUp={keyboardLift > 0}
            dictating={dictating}
            buttonStyle={inputStyles.controlButton}
            disabledButtonStyle={inputStyles.disabled}
            onAttachImage={() => void attachImage('library')}
            onAttachFile={() => void attachImage('files')}
            onDismissKeyboard={controller.terminalSend.dismissSoftwareKeyboard}
          />
          {liveField}
          {mic(inputStyles.controlButton)}
        </View>
      )}
    </Animated.View>
  )
}

export type LiveInputFieldController = Pick<
  MobileSessionGroups,
  'liveInputDraft' | 'liveInput' | 'terminalSend' | 'dockKeys'
>

// Only this field reads the typed text, so a keystroke re-renders it and not the dock or session.
function LiveInputField({
  controller,
  onFocus,
  trailing
}: {
  controller: LiveInputFieldController
  onFocus: () => void
  trailing: ReactNode
}) {
  const inputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  const { liveInputCapture } = controller.liveInputDraft
  const { handleLiveInputChange, handleLiveInputKeyPress, liveInputRef, canSend } =
    controller.liveInput
  const { bindLiveInputField, submitLiveInput } = controller.terminalSend
  const { dockKeys } = controller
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
      importantForAutofill="no"
    />
  )
}
