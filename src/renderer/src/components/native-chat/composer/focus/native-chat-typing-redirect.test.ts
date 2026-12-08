// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { shouldRedirectNativeChatTyping } from './native-chat-typing-redirect'

it('leaves Space and Enter to a focused notice summary and sends letters to the chat input', () => {
  const target = document.createElement('summary')
  const redirects = ['Enter', ' ', 'a'].map((key) =>
    shouldRedirectNativeChatTyping(
      { key, ctrlKey: false, metaKey: false, defaultPrevented: false, target },
      true
    )
  )
  expect(redirects).toEqual([false, false, true])
})
