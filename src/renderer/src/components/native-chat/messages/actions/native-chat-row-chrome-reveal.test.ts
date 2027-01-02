import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_ROW_CHROME_REVEAL,
  NATIVE_CHAT_TIMESTAMP_REVEAL,
  nativeChatRowChromeReveal
} from './native-chat-row-chrome-reveal'

describe('nativeChatRowChromeReveal', () => {
  it('keeps timestamps visible in bot chats and hover-revealed elsewhere when actions stay visible', () => {
    expect(nativeChatRowChromeReveal(true, false)).toEqual({})
    expect(nativeChatRowChromeReveal(false, false)).toEqual({
      timestampClassName: NATIVE_CHAT_TIMESTAMP_REVEAL
    })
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
