// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { NativeChatBotAsks } from './NativeChatBotAsks'

// One server's ask waiting, as the bot's host would report it.
vi.mock('@/components/bots/use-paired-server-asks', () => ({
  usePairedServerAsks: () => [
    { messageId: 'm1', environmentId: 'e1', serverName: 'build-box', kind: 'server_access' }
  ],
  usePairedServerCardsForHosts: () => new Map()
}))

afterEach(cleanup)

// The dock's short-pane fit measures and un-shrinks only its direct children.
it("keeps paired servers' asks a direct child of the dock with pinning off", () => {
  const bot = makeTestBot({ hostId: 'local', chatSessionId: 'home' })
  const view = render(
    <div data-native-chat-dock>
      <NativeChatBotAsks
        bot={bot}
        chat={{ sessionId: 'home', target: { kind: 'local' } }}
        focusComposer={() => {}}
      />
    </div>
  )
  const asks = view.container.querySelector('[data-native-chat-paired-server-asks]')!
  expect(asks.parentElement).toBe(view.container.querySelector('[data-native-chat-dock]'))
})
