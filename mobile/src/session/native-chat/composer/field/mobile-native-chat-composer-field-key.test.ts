import { describe, expect, it } from 'vitest'
import {
  mobileNativeChatComposerFieldKeyAction,
  type MobileNativeChatComposerFieldKey,
  type MobileNativeChatComposerFieldKeyContext
} from './mobile-native-chat-composer-field-key'

const sendChord: MobileNativeChatComposerFieldKey = {
  key: 'Enter',
  keyCode: 13,
  isComposing: true,
  repeat: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: true
}

const composingHangul: MobileNativeChatComposerFieldKeyContext = {
  composingText: '하',
  primaryModifier: 'Control',
  canSubmit: true,
  canAcceptSuggestion: false
}

describe('mobileNativeChatComposerFieldKeyAction while a composition is open', () => {
  it('submits Ctrl+Enter sent as a real Enter over a composing Hangul syllable', () => {
    expect(mobileNativeChatComposerFieldKeyAction(sendChord, composingHangul)).toBe('submit')
    expect(
      mobileNativeChatComposerFieldKeyAction(sendChord, { ...composingHangul, composingText: 'ㅎ' })
    ).toBe('submit')
  })

  it('submits Cmd+Enter over a composing Hangul syllable on an Apple keyboard', () => {
    expect(
      mobileNativeChatComposerFieldKeyAction(
        { ...sendChord, ctrlKey: false, metaKey: true },
        { ...composingHangul, primaryModifier: 'Meta' }
      )
    ).toBe('submit')
  })

  it('submits once for a held chord: its repeats are swallowed', () => {
    expect(
      mobileNativeChatComposerFieldKeyAction({ ...sendChord, repeat: true }, composingHangul)
    ).toBe('swallow')
  })

  it('leaves a keyCode 229 chord to the IME', () => {
    expect(
      mobileNativeChatComposerFieldKeyAction({ ...sendChord, keyCode: 229 }, composingHangul)
    ).toBe('pass')
  })

  it('leaves plain Enter and Shift+Enter to commit the syllable', () => {
    expect(
      mobileNativeChatComposerFieldKeyAction({ ...sendChord, ctrlKey: false }, composingHangul)
    ).toBe('pass')
    expect(
      mobileNativeChatComposerFieldKeyAction({ ...sendChord, shiftKey: true }, composingHangul)
    ).toBe('pass')
  })

  it.each(['か', 'ni'])(
    'leaves the chord to the IME over composing %s, which may still convert',
    (text) => {
      expect(
        mobileNativeChatComposerFieldKeyAction(sendChord, {
          ...composingHangul,
          composingText: text
        })
      ).toBe('pass')
    }
  )
})
