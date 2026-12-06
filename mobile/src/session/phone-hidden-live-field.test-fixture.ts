import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { TextInputInstance } from 'react-native'
import { NO_STICKY_MODIFIERS } from '../terminal/key-input/terminal-sticky-modifiers'
import { createLiveInputCapture } from '../terminal/session/input-controls/live-input-capture'
import { PhoneHiddenLiveField } from './MobileSessionLiveInputField'
import type { MobileSessionController } from './use-mobile-session-controller'

// Every text the field reports, in order, as the session's live-input mirror receives it.
const received: string[] = []
Object.assign(globalThis, { liveInputTexts: received })

const liveInputCapture = createLiveInputCapture()
const liveInputRef: { current: TextInputInstance | null } = { current: null }

const controller: Pick<
  MobileSessionController,
  | 'bindLiveInputField'
  | 'canSend'
  | 'dockKeys'
  | 'handleLiveInputChange'
  | 'handleLiveInputKeyPress'
  | 'liveInputCapture'
  | 'liveInputRef'
  | 'submitLiveInput'
> = {
  bindLiveInputField: (node) => {
    liveInputRef.current = node
  },
  canSend: true,
  dockKeys: {
    modifiers: NO_STICKY_MODIFIERS,
    chordInput: () => null,
    takeModifiers: () => NO_STICKY_MODIFIERS,
    tapModifier: () => {},
    sendKey: () => {},
    interceptTypedCharacter: () => false
  },
  // Like the session: the field echoes what it reported, which keeps it a controlled input.
  handleLiveInputChange: ({ nativeEvent }) => {
    received.push(nativeEvent.text)
    liveInputCapture.set(nativeEvent.text)
  },
  handleLiveInputKeyPress: () => {},
  liveInputCapture,
  liveInputRef,
  submitLiveInput: () => {}
}

createRoot(document.getElementById('root')!).render(
  createElement(PhoneHiddenLiveField, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture provides every field the live field reads; the test only types into it.
    controller: controller as MobileSessionController,
    onFocus: () => {}
  })
)
