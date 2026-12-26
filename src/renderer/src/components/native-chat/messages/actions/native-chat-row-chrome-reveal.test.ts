import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_ROW_CHROME_REVEAL,
  nativeChatRowChromeReveal
} from './native-chat-row-chrome-reveal'

describe('nativeChatRowChromeReveal', () => {
  it('keeps all row chrome visible when nothing is revealed', () => {
    expect(nativeChatRowChromeReveal(false, false)).toEqual({})
    expect(nativeChatRowChromeReveal(true, false)).toEqual({})
  })

  it('reveals only actions in bot chats so timestamps stay visible', () => {
    expect(nativeChatRowChromeReveal(true, true)).toEqual({
      actionsClassName: NATIVE_CHAT_ROW_CHROME_REVEAL
    })
  })

  it('keeps the existing whole-chrome reveal outside bot chats', () => {
    expect(nativeChatRowChromeReveal(false, true)).toEqual({
      containerClassName: NATIVE_CHAT_ROW_CHROME_REVEAL
    })
  })
})
