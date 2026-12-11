// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { botRequestCardBody } from '../../../../../shared/bots/bot-request-card'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import {
  PairedServerAskList,
  type PairedServerAskCard
} from '../../../../../shared/rpc-contract/paired-server-asks-params'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { PairedServerHostRead } from '@/components/bots/paired-server-host-match'
import {
  clientAsksFromJournal,
  resolveSenderChatPairedServerAsks
} from './sender-chat-paired-server-asks'

const STUDIO_MAC_INSTALL = 'install-studio-mac'
const OTHER_MAC_INSTALL = 'install-other-mac'
const SHARED_HOST: ExecutionHostId = toRuntimeExecutionHostId('env-shared-builder')

const rpcCalls = vi.hoisted(() =>
  vi.fn(async (_target: unknown, _method: string, _params?: unknown): Promise<unknown> => ({}))
)
const openBotChat = vi.hoisted(() => vi.fn(async (bot: Bot) => bot.chatSessionId ?? 'chat-design'))
const openBotSession = vi.hoisted(() => vi.fn())
const useBotNow = vi.hoisted(() =>
  vi.fn((): { needsYou: number; ownNeeds: unknown[] } => ({
    needsYou: 1,
    ownNeeds: []
  }))
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpcCalls }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', async (original) => ({
  ...(await original<object>()),
  sharedBotHostOf: (hostId: ExecutionHostId) =>
    hostId === SHARED_HOST ? { botName: 'Builder' } : null
}))
vi.mock('@/lib/bot-catalog', async (original) => ({
  ...(await original<object>()),
  openBotChat,
  useListedBotItemsNeedingOwner: () => 0
}))
vi.mock('@/components/bots/bot-session-open', () => ({ openBotSession }))
vi.mock('@/components/bots/use-bot-now', () => ({ useBotNow }))

import { NativeChatPairedServerAskStack } from './NativeChatPairedServerAskStack'
import { PairedAskNeedRow } from '@/components/bots/BotPairedAskNeedRow'
import { BotHoverNeedsYou } from '@/components/bots/BotHoverNeedsYou'

const makeCard = (
  messageId: string,
  waitingMessageIds: string[] = [messageId]
): PairedServerAskCard =>
  PairedServerAskList.parse({
    cards: [
      {
        kind: 'server_access',
        messageId,
        waitingMessageIds,
        environmentId: 'env-dev-linux',
        serverName: 'dev-linux',
        botId: 'agent-design',
        botName: 'Design',
        botChatSessionId: 'chat-design',
        rootSession: '',
        from: { label: 'dev-linux', sender: null },
        subject: '',
        body: '',
        createdAt: '2026-12-10T18:12:00Z'
      }
    ]
  }).cards[0]

const makeBot = (overrides: Partial<Bot> = {}): Bot => ({
  id: 'agent-design',
  name: 'Design',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'design',
  folderWorkspaceId: 'fw-design',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-design',
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

const journalAsk = (messageId: string, installationId: string) => ({
  body: botRequestCardBody({
    toBotId: 'agent-design',
    toBotName: 'Design',
    purpose: 'question',
    subject: 'Empty state',
    messageId,
    client: { installationId, computer: 'Studio Mac' }
  })
})

describe('resolveSenderChatPairedServerAsks', () => {
  it('targets this chat’s oldest held ask behind a server prompt and hides cards for unreachable computers', () => {
    const reads = new Map<ExecutionHostId, PairedServerHostRead>([
      [LOCAL_EXECUTION_HOST_ID, { installationId: STUDIO_MAC_INSTALL, servers: [] }]
    ])
    const cardsByHost = new Map<ExecutionHostId, readonly PairedServerAskCard[]>([
      [LOCAL_EXECUTION_HOST_ID, [makeCard('msg-1', ['msg-1', 'msg-2'])]]
    ])

    // Chat A sent msg-1 and msg-2: matches msg-1 first.
    const chatA = clientAsksFromJournal([
      journalAsk('msg-1', STUDIO_MAC_INSTALL),
      journalAsk('msg-2', STUDIO_MAC_INSTALL)
    ])
    expect(resolveSenderChatPairedServerAsks({ clientAsks: chatA, reads, cardsByHost })).toEqual([
      { hostId: LOCAL_EXECUTION_HOST_ID, card: makeCard('msg-1', ['msg-1', 'msg-2']) }
    ])

    // Chat B sent msg-2 only: targets msg-2 so Allow once / Not now answers Chat B's ask.
    const chatB = clientAsksFromJournal([journalAsk('msg-2', STUDIO_MAC_INSTALL)])
    expect(resolveSenderChatPairedServerAsks({ clientAsks: chatB, reads, cardsByHost })).toEqual([
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        card: { ...makeCard('msg-1', ['msg-1', 'msg-2']), messageId: 'msg-2' }
      }
    ])

    // Viewer without access to OTHER_MAC_INSTALL gets no cards.
    const unreachable = clientAsksFromJournal([journalAsk('msg-1', OTHER_MAC_INSTALL)])
    expect(
      resolveSenderChatPairedServerAsks({ clientAsks: unreachable, reads, cardsByHost })
    ).toEqual([])
  })
})

describe('NativeChatPairedServerAskStack & Needs you surfaces', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let liveCards: PairedServerAskCard[] = []

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    liveCards = [makeCard('msg-1')]
    rpcCalls.mockReset()
    openBotChat.mockClear()
    openBotSession.mockClear()
    rpcCalls.mockImplementation(async (_target, method) => {
      if (method === 'status.get') {
        return { hostDescriptor: { installationId: STUDIO_MAC_INSTALL } }
      }
      if (method === 'pairedServerAsks.servers') {
        return { servers: [] }
      }
      if (method === 'pairedServerAsks.list') {
        return { cards: liveCards }
      }
      if (method === 'pairedServerAsks.decide') {
        return { decided: true }
      }
      return {}
    })
    publishBots([makeBot()])
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (node: React.ReactNode): void => act(() => root.render(node))
  const buttons = (): HTMLButtonElement[] => [...container.querySelectorAll('button')]

  it('shows Allow once (primary), Always allow, and Not now for a teammate on a shared agent who owns the receiving computer, and clears on answer', async () => {
    const sharedBuilder = stampBotHost(
      SHARED_HOST,
      makeBot({
        id: 'agent-builder',
        name: 'Builder',
        chatSessionId: 'chat-builder'
      })
    )
    render(
      <NativeChatPairedServerAskStack
        bot={sharedBuilder}
        sessionId="chat-builder"
        items={[journalAsk('msg-1', STUDIO_MAC_INSTALL)]}
      />
    )

    await vi.waitFor(() =>
      expect(buttons().map((button) => button.textContent)).toEqual([
        'Allow once',
        'Always allow',
        'Not now'
      ])
    )
    expect(buttons()[0]?.getAttribute('data-native-chat-prompt-card-focus-target')).toBe('true')
    expect(container.textContent).toContain('Let agents on dev-linux message bots here?')

    // Clicking Allow once calls pairedServerAsks.decide on the receiving computer's host (local).
    act(() => buttons()[0]!.click())
    await vi.waitFor(() =>
      expect(rpcCalls).toHaveBeenCalledWith({ kind: 'local' }, 'pairedServerAsks.decide', {
        messageId: 'msg-1',
        decision: 'once'
      })
    )

    // When any surface settles the prompt, botsChanged clears the sender-chat stack too.
    liveCards = []
    act(() => emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, { kinds: ['chats'] }))
    await vi.waitFor(() => expect(buttons()).toEqual([]))
  })

  it('shows no buttons when the viewer cannot act on the receiving computer', async () => {
    render(
      <NativeChatPairedServerAskStack
        bot={null}
        sessionId="chat-builder"
        items={[journalAsk('msg-1', OTHER_MAC_INSTALL)]}
      />
    )

    // Flush microtasks/effects; no host matches OTHER_MAC_INSTALL so no card or buttons render.
    await act(async () => {})
    expect(buttons()).toEqual([])
    expect(container.querySelector('[data-native-chat-paired-server-asks]')).toBeNull()
    expect(rpcCalls).not.toHaveBeenCalledWith(expect.anything(), 'pairedServerAsks.list', {})
  })

  it('Needs you row and hover card still show the prompt and open Design’s Home chat', async () => {
    const design = makeBot()
    const card = makeCard('msg-1')
    const onReview = vi.fn()
    useBotNow.mockReturnValue({
      needsYou: 1,
      ownNeeds: [{ kind: 'paired-ask', key: 'paired-ask:msg-1', card }]
    })

    render(
      <TooltipProvider>
        <div>
          <PairedAskNeedRow bot={design} card={card} />
          <BotHoverNeedsYou bot={design} onReview={onReview} />
        </div>
      </TooltipProvider>
    )

    expect(container.textContent).toContain('Let agents on dev-linux message bots here?')
    expect(container.textContent).toContain('Permission needed')

    const openBtn = buttons().find((button) => button.textContent === 'Open')
    expect(openBtn).toBeTruthy()
    act(() => openBtn!.click())
    await vi.waitFor(() => expect(openBotChat).toHaveBeenCalledWith(design))
    await vi.waitFor(() => expect(openBotSession).toHaveBeenCalledWith(design, 'chat-design'))

    const reviewBtn = buttons().find((button) => button.textContent?.includes('Review'))
    expect(reviewBtn).toBeTruthy()
    act(() => reviewBtn!.click())
    expect(onReview).toHaveBeenCalledTimes(1)
  })
})
