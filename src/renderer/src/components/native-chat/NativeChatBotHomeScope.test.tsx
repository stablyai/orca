// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { NativeChatBotKickoffView } from './native-chat-bot-kickoff-view'
import { NativeChatBotHomeScope } from './NativeChatBotHomeScope'

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
})

function kickoffOf(bot: NativeChatBotKickoffView['bot']): NativeChatBotKickoffView {
  return {
    live: false,
    bot,
    sessionId: 'session',
    firstScreen: null,
    firstKickoffId: null,
    send: async () => true,
    sendBlockedReason: () => undefined
  }
}

const bot = makeTestBot()

it('keeps the transcript scroller mounted when the reused list switches between bot and plain chats', () => {
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const renderScope = (kickoff: NativeChatBotKickoffView): void =>
    act(() =>
      root?.render(
        <NativeChatBotHomeScope kickoff={kickoff} isVisible>
          <div data-native-chat-scroll />
        </NativeChatBotHomeScope>
      )
    )

  renderScope(kickoffOf(bot))
  const scroller = container.querySelector('[data-native-chat-scroll]')
  renderScope(kickoffOf(null))
  expect(container.querySelector('[data-native-chat-scroll]')).toBe(scroller)
  renderScope(kickoffOf(bot))
  expect(container.querySelector('[data-native-chat-scroll]')).toBe(scroller)
})
