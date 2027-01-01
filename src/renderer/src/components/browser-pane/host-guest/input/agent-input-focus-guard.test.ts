// @vitest-environment happy-dom
import { expect, it, onTestFinished } from 'vitest'
import { beginAgentInputFocusGuard, watchUserComposition } from './agent-input-focus-guard'

// Without the refusal, an agent's press cuts off the user's unfinished text and takes their next key.
it('refuses agent input while the user composes inside an embedded page', () => {
  const unwatch = watchUserComposition()
  const userPage = Object.assign(document.createElement('webview'), {
    sendToFrame: () => Promise.resolve()
  })
  const chat = document.createElement('textarea')
  onTestFinished(() => {
    unwatch()
    userPage.remove()
    chat.remove()
  })
  userPage.tabIndex = 0
  document.body.append(userPage, chat)
  userPage.focus()
  const report = (composing: boolean, frameId: [number, number], isAnswer = false): void => {
    const message = { channel: 'orca:guest-composition', args: [composing, isAnswer], frameId }
    userPage.dispatchEvent(Object.assign(new Event('ipc-message'), message))
  }

  report(true, [1, 1])
  expect(beginAgentInputFocusGuard('agent-page', 'during')).toBe('composing')
  // The user moves on to another iframe before the first one's last messages arrive.
  report(true, [2, 1])
  report(true, [1, 1], true)
  report(false, [1, 1])
  expect(beginAgentInputFocusGuard('agent-page', 'in another iframe')).toBe('composing')
  report(false, [2, 1])
  expect(beginAgentInputFocusGuard('agent-page', 'after')).toBe('ready')

  chat.focus()
  chat.dispatchEvent(new Event('compositionstart'))
  report(true, [1, 1])
  expect(beginAgentInputFocusGuard('agent-page', 'late report')).toBe('composing')
})
