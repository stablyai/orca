// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BOT_REQUEST_FIXTURE_CHAT,
  botRequestMailFixture
} from '../../../../../../src/shared/agent-session/bot-request-mail.test-fixture'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { MobileNativeChatItemSourceContext } from '../projection/mobile-native-chat-item-read'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'

// The chat the host names for the request; undefined is a host from before it named one.
const host = vi.hoisted(() => {
  const reading: { chatId: string | null | undefined } = { chatId: null }
  return reading
})

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null }
}))
vi.mock('../message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: ({ content }: { content: string }) => <span data-shown={content} />
}))
vi.mock('../../../../components/code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: ({ text }: { text: string }) => <span data-copied={text} />
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReducedMotionEnabled: () => true
}))
vi.mock('../bot-cards/mobile-bot-card-operations', () => ({
  botRequestOutcomeRead: {
    request: async () => ({ chatId: host.chatId }),
    interpret: (reading: { chatId?: string | null }) => reading
  }
}))

const CLIENT: RpcClient = {
  sendRequest: async () => ({ id: 'request', ok: true as const, result: {} }),
  subscribe: () => () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  updateTerminalSubscriptionViewport: () => {},
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}
const SOURCE = { client: CLIENT, sessionId: BOT_REQUEST_FIXTURE_CHAT }
const SENDERS = createMobileAgentMessageSource()

let tree: ReactTestRenderer | undefined
afterEach(() => {
  act(() => tree?.unmount())
  tree = undefined
})

let next = 0
async function open(purpose: 'question' | 'handoff' | 'status', chatId: string | null | undefined) {
  host.chatId = chatId
  next += 1
  const message = botRequestMailFixture({ purpose, messageId: `msg_mobile_${next}` })
  await act(async () => {
    tree = create(
      <MobileAgentMessageContext.Provider value={SENDERS}>
        <MobileNativeChatItemSourceContext.Provider value={SOURCE}>
          <MobileNativeChatAgentMessageCard
            message={message}
            from={message.from}
            fontScale={1}
            attachments={null}
          />
        </MobileNativeChatItemSourceContext.Provider>
      </MobileAgentMessageContext.Provider>
    )
  })
  await act(async () =>
    tree!.root
      .findByProps({ testID: 'agent-message-card' })
      .findAll((node) => typeof node.props.onPress === 'function')[0]!
      .props.onPress()
  )
  const one = (prop: string): string =>
    String(tree!.root.find((node) => typeof node.props[prop] === 'string').props[prop])
  const said = (text: string): boolean =>
    tree!.root.findAll((node) => node.children.some((child) => child === text)).length > 0
  return { shown: one('data-shown'), copied: one('data-copied'), said }
}

const NOTE = "Copy includes hidden notes."
const HANDOFF = "Handoff: this chat's agent now owns the job."

it("shows a question and a handoff this chat's host holds without Orca's notes; Copy keeps them", async () => {
  for (const purpose of ['question', 'handoff'] as const) {
    const row = await open(purpose, BOT_REQUEST_FIXTURE_CHAT)
    expect(row.shown).toBe(
      'Is the 2.14 install page ready to publish?\n\nCheck the Linux tarball steps against the new layout.'
    )
    expect(row.copied).toContain('"botRequest"')
    expect(row.said(NOTE)).toBe(true)
    expect(row.said(HANDOFF)).toBe(purpose === 'handoff')
    act(() => tree?.unmount())
  }
})

it('shows the whole mail as today for an FYI, another chat or an older host', async () => {
  for (const [purpose, chatId] of [
    ['status', BOT_REQUEST_FIXTURE_CHAT],
    ['question', 'another-chat'],
    ['question', undefined]
  ] as const) {
    const row = await open(purpose, chatId)
    expect(row.shown).toContain('"botRequest"')
    expect(row.shown).toBe(row.copied)
    expect(row.said(NOTE)).toBe(false)
    expect(row.said(HANDOFF)).toBe(false)
    act(() => tree?.unmount())
  }
})
