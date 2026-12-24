import type { ReactNode } from 'react'
import { View } from 'react-native'
import { composerInputStylesSheet } from '../components/composer-input/composer-input-styles'
import { TextField } from '../components/composer-input/TextField'
import { terminalDockStylesSheet } from '../terminal/session/accessory-keys/terminal-dock-styles'
import { useLiveInputCaptureText } from '../terminal/session/input-controls/live-input-capture'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileSessionController } from './use-mobile-session-controller'

// The phone toolbar replaces the field's face, but the field still takes every keystroke and IME composition.
export function PhoneHiddenLiveField({
  controller,
  onFocus
}: {
  controller: MobileSessionController
  onFocus: () => void
}) {
  const dockStyles = useThemedStyles(terminalDockStylesSheet)
  return (
    <View style={dockStyles.hiddenLiveField} pointerEvents="none">
      <LiveInputField controller={controller} onFocus={onFocus} trailing={null} />
    </View>
  )
}

// Only this field reads the typed text, so a keystroke re-renders it and not the dock or session.
export function LiveInputField({
  controller,
  onFocus,
  trailing
}: {
  controller: MobileSessionController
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
      importantForAutofill="no"
    />
  )
}
