import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { TextInputInstance } from 'react-native'
import { useTerminalTextFieldSubmitBinding } from '../terminal/live-input/use-terminal-text-field-submit-binding'
import { NO_STICKY_MODIFIERS } from '../terminal/key-input/terminal-sticky-modifiers'
import { createLiveInputCapture } from '../terminal/session/input-controls/live-input-capture'
import { PhoneHiddenLiveField } from './MobileSessionLiveInputField'
import type { MobileSessionController } from './use-mobile-session-controller'

// Every text the field commits, in order: the session holds composing text until its commit.
const committed: string[] = []
Object.assign(globalThis, { liveInputCommits: committed })

const liveInputCapture = createLiveInputCapture()
const liveInputRef: { current: TextInputInstance | null } = { current: null }

type LiveFieldController = Pick<
  MobileSessionController,
  | 'bindLiveInputField'
  | 'canSend'
  | 'dockKeys'
  | 'handleLiveInputChange'
  | 'handleLiveInputKeyPress'
  | 'liveInputCapture'
  | 'liveInputRef'
  | 'submitLiveInput'
>

// Like the session: the field echoes what it reported, which keeps it a controlled input.
const handleLiveInputChange: LiveFieldController['handleLiveInputChange'] = ({ nativeEvent }) => {
  if (nativeEvent.isComposing !== true) {
    committed.push(nativeEvent.text)
  }
  liveInputCapture.set(nativeEvent.text)
}

function PhoneLiveFieldHarness() {
  // The session's own binding, which reports an IME commit that no input event follows.
  const bindLiveInputField = useTerminalTextFieldSubmitBinding(
    liveInputRef,
    () => {},
    undefined,
    (text) => handleLiveInputChange({ nativeEvent: { text, isComposing: false } })
  )
  const controller: LiveFieldController = {
    bindLiveInputField,
    canSend: true,
    dockKeys: {
      modifiers: NO_STICKY_MODIFIERS,
      chordInput: () => null,
      takeModifiers: () => NO_STICKY_MODIFIERS,
      tapModifier: () => {},
      sendKey: () => {},
      interceptTypedCharacter: () => false
    },
    handleLiveInputChange,
    handleLiveInputKeyPress: () => {},
    liveInputCapture,
    liveInputRef,
    submitLiveInput: () => {}
  }
  return createElement(PhoneHiddenLiveField, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture provides every field the live field reads; the test only types into it.
    controller: controller as MobileSessionController,
    onFocus: () => {}
  })
}

createRoot(document.getElementById('root')!).render(createElement(PhoneLiveFieldHarness))
