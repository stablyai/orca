import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  noteNativeChatImeTyping,
  shouldHoldNativeChatComposerForIme
} from './native-chat-composer-ime-hold'

const SCOPE = 'ime-hold-scope'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

// Data loss: replacing the composer mid-sentence drops all that the IME commits afterwards.
it('keeps the composer for a card only while an unsent message is being typed with an IME', () => {
  updateNativeChatComposerDraft(SCOPE, { text: '今天' }, 'deferred')
  noteNativeChatImeTyping(SCOPE, 'key')
  expect(shouldHoldNativeChatComposerForIme(SCOPE)).toBe(false)

  noteNativeChatImeTyping(SCOPE, 'ime')
  vi.advanceTimersByTime(2900)
  noteNativeChatImeTyping(SCOPE, 'key')
  vi.advanceTimersByTime(2900)
  expect(shouldHoldNativeChatComposerForIme(SCOPE)).toBe(true)

  updateNativeChatComposerDraft(SCOPE, { text: '' }, 'deferred')
  expect(shouldHoldNativeChatComposerForIme(SCOPE)).toBe(false)

  updateNativeChatComposerDraft(SCOPE, { text: '今天' }, 'deferred')
  vi.advanceTimersByTime(200)
  expect(shouldHoldNativeChatComposerForIme(SCOPE)).toBe(false)
})
