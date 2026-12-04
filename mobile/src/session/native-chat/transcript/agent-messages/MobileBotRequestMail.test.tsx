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

// What the host says of the request; an older host says only the chat, or nothing.
type Reading = { chatId?: string | null; admitted?: boolean }
const host = vi.hoisted(() => {
  const said: { reading: Reading } = { reading: {} }
  return said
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
    request: async () => host.reading,
    interpret: (reading: Reading) => reading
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
async function open(
  purpose: 'question' | 'handoff' | 'status',
  reading: Reading,
  mailbox?: string
) {
  host.reading = reading
  next += 1
  const message = botRequestMailFixture({ purpose, messageId: `msg_mobile_${next}`, mailbox })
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

const NOTE = 'Copy includes hidden notes.'
const HANDOFF = 'This chat now owns the job.'

const ADMITTED = { chatId: BOT_REQUEST_FIXTURE_CHAT, admitted: true }

it("shows a question and a handoff this chat's host holds without Orca's notes; Copy keeps them", async () => {
  for (const [purpose, reading, mailbox] of [
    ['question', ADMITTED, undefined],
    ['handoff', ADMITTED, undefined],
    // A Run's coordinator reads it through the Run's mailbox, so the record names no chat.
    ['question', { chatId: null, admitted: true }, 'run:run_docs'],
    // An older host, naming this chat.
    ['question', { chatId: BOT_REQUEST_FIXTURE_CHAT }, undefined]
  ] as const) {
    const row = await open(purpose, reading, mailbox)
    expect(row.shown).toBe(
      'Is the 2.14 install page ready to publish?\n\nCheck the Linux tarball steps against the new layout.'
    )
    expect(row.copied).toContain('"botRequest"')
    expect(row.said(NOTE)).toBe(true)
    expect(row.said(HANDOFF)).toBe(purpose === 'handoff')
    act(() => tree?.unmount())
  }
})

it('shows the whole mail as today for an FYI, an unknown request, another chat or an older host', async () => {
  for (const [purpose, reading, mailbox] of [
    ['status', ADMITTED, undefined],
    ['question', { chatId: null, admitted: false }, undefined],
    [
      'question',
      { chatId: null, admitted: true },
      'orca_session_id:33333333-3333-4333-8333-333333333333'
    ],
    ['question', { chatId: 'another-chat' }, undefined],
    ['question', {}, undefined],
    ['question', { chatId: null }, 'run:run_docs']
  ] as const) {
    const row = await open(purpose, reading, mailbox)
    expect(row.shown).toContain('"botRequest"')
    expect(row.shown).toBe(row.copied)
    expect(row.said(NOTE)).toBe(false)
    expect(row.said(HANDOFF)).toBe(false)
    act(() => tree?.unmount())
  }
})
