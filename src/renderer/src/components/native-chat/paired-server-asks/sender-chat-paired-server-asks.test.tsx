// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botRequestCardBody } from '../../../../../shared/bots/requests/bot-request-card'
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
import type { PairedServerHostRead } from '@/components/bots/hosts/paired-server-host-match'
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

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpcCalls }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', async (original) => ({
  ...(await original<object>()),
  sharedBotHostOf: (hostId: ExecutionHostId) =>
    hostId === SHARED_HOST ? { botName: 'Builder' } : null
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import {
  NativeChatPairedServerAskStack,
  PairedServerAskCardView
} from './NativeChatPairedServerAskStack'
import { NativeChatClientAskRequestCard } from '../NativeChatClientAskRequestCard'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'

const VISUAL_OWNER = {
  target: { kind: 'local' } as const,
  sessionId: 'chat-builder',
  worktreeId: 'wt-builder'
}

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

describe('NativeChatPairedServerAskStack sender-chat behavior', () => {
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
  const buttons = (): HTMLButtonElement[] => [
    ...container.querySelectorAll<HTMLButtonElement>('button:not([aria-haspopup])')
  ]

  it('shows Allow once, Always allow, and Deny for a teammate on a shared agent who owns the receiving computer, and clears on answer', async () => {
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
        'Deny'
      ])
    )
    expect(container.textContent).toContain('Let dev-linux message your bots?')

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

  it('keeps current pending asks pinned when the displayed history page shows older rows', async () => {
    const olderRow = { body: { kind: 'status' as const, text: 'Earlier turn' } }
    render(
      <NativeChatPairedServerAskStack
        bot={null}
        sessionId="chat-builder"
        session={{
          journalItems: [olderRow],
          liveJournalItems: [journalAsk('msg-1', STUDIO_MAC_INSTALL)]
        }}
      />
    )

    await vi.waitFor(() =>
      expect(buttons().map((button) => button.textContent)).toEqual([
        'Allow once',
        'Always allow',
        'Deny'
      ])
    )
    expect(container.textContent).toContain('Let dev-linux message your bots?')
  })

  it('shows a held ask outside the retained live tail once when opened via historical Find, respecting viewer permissions', async () => {
    const liveTailRow = { body: { kind: 'status' as const, text: 'Recent live turn' } }
    const oldHeldAsk = journalAsk('msg-old', STUDIO_MAC_INSTALL)
    liveCards = [makeCard('msg-old')]

    // Older held ask only in displayed journalItems (outside retained liveJournalItems): renders once.
    render(
      <NativeChatPairedServerAskStack
        bot={null}
        sessionId="chat-builder"
        session={{
          journalItems: [oldHeldAsk],
          liveJournalItems: [liveTailRow]
        }}
      />
    )
    await vi.waitFor(() =>
      expect(buttons().map((button) => button.textContent)).toEqual([
        'Allow once',
        'Always allow',
        'Deny'
      ])
    )
    expect(container.querySelectorAll('[data-native-chat-paired-server-ask]')).toHaveLength(1)

    // Same held ask present in both displayed and live arrays: deduplicated, still renders once.
    render(
      <NativeChatPairedServerAskStack
        bot={null}
        sessionId="chat-builder"
        session={{
          journalItems: [oldHeldAsk],
          liveJournalItems: [oldHeldAsk, liveTailRow]
        }}
      />
    )
    await act(async () => {})
    expect(container.querySelectorAll('[data-native-chat-paired-server-ask]')).toHaveLength(1)

    // Viewer without access to the receiving computer still sees no card or buttons for an older ask.
    render(
      <NativeChatPairedServerAskStack
        bot={null}
        sessionId="chat-builder"
        session={{
          journalItems: [journalAsk('msg-old', OTHER_MAC_INSTALL)],
          liveJournalItems: [liveTailRow]
        }}
      />
    )
    await act(async () => {})
    expect(buttons()).toEqual([])
    expect(container.querySelector('[data-native-chat-paired-server-asks]')).toBeNull()
  })

  const sentByButton = (card: PairedServerAskCard): Record<string, string> => {
    const sent: Record<string, string> = {}
    let pressed = ''
    render(
      <PairedServerAskCardView
        card={card}
        botName="Design"
        submitting={undefined}
        onDecide={(decision) => void (sent[pressed] = decision)}
      />
    )
    for (const button of container.querySelectorAll('button')) {
      pressed = button.textContent
      act(() => button.click())
    }
    return sent
  }

  it('sends each answer as the decision its host expects', () => {
    expect(sentByButton(makeCard('msg-1'))).toEqual({
      'Allow once': 'once',
      'Always allow': 'allow',
      Deny: 'not_now'
    })
    expect(sentByButton({ ...makeCard('msg-1'), kind: undefined })).toEqual({
      'Allow once': 'once',
      'Always allow dev-linux': 'always',
      Deny: 'deny'
    })
    expect(container.textContent).toContain('dev-linux wants to message Design on this computer')
  })

  it.each(['bots', '<server/> & {{server}}'])('bolds only the server name %s', (serverName) => {
    sentByButton({ ...makeCard('msg-1'), serverName })
    const group = container.querySelector('[role="group"]')!
    expect(group.getAttribute('aria-label')).toBe(`Let ${serverName} message your bots?`)
    expect(group.querySelector('p')!.textContent).toBe(`Let ${serverName} message your bots?`)
    const bold = group.querySelectorAll('strong')
    expect(bold).toHaveLength(1)
    expect(bold[0]!.textContent).toBe(serverName)
    expect(bold[0]!.previousSibling?.textContent).toBe('Let ')
  })

  it('ignores a held Enter or Space on the allow buttons but takes a fresh press', () => {
    const onDecide = vi.fn()
    render(
      <PairedServerAskCardView
        card={makeCard('msg-1')}
        botName="Design"
        submitting={undefined}
        onDecide={onDecide}
      />
    )
    // As a browser does: Enter activates on keydown and Space on keyup, unless prevented.
    const press = (button: HTMLButtonElement, type: string, key: string, repeat = false): void => {
      const event = new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true })
      act(() => {
        if (button.dispatchEvent(event) && type === (key === ' ' ? 'keyup' : 'keydown')) {
          button.click()
        }
      })
    }
    for (const [index, decision] of ['once', 'allow'].entries()) {
      const button = buttons()[index]!
      onDecide.mockClear()
      press(button, 'keydown', 'Enter', true)
      press(button, 'keydown', ' ', true)
      press(button, 'keyup', ' ')
      expect(onDecide).not.toHaveBeenCalled()
      press(button, 'keydown', 'Enter')
      press(button, 'keydown', ' ')
      press(button, 'keyup', ' ')
      expect(onDecide.mock.calls).toEqual([[decision], [decision]])
    }
  })

  it('opens the info popover on host-owned colors, and Escape returns focus to its button', async () => {
    sentByButton(makeCard('msg-1'))
    const info = container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!
    const popover = (): Element | null => document.querySelector('[data-slot="popover-content"]')
    expect(popover()?.textContent).toContain('dev-linux sent one of your bots a message')
    expect(popover()?.textContent).not.toContain('Design')
    expect(popover()?.classList).toContain('plugin-security-chrome')
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    await vi.waitFor(() => expect(popover()).toBeNull())
    await vi.waitFor(() => expect(document.activeElement).toBe(info))
  })
})

describe('NativeChatClientAskRequestCard delivery and settlement states', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    rpcCalls.mockReset()
    publishBots([makeBot()])
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const render = (node: React.ReactNode): void => act(() => root.render(node))
  const client = { installationId: STUDIO_MAC_INSTALL, computer: 'Studio Mac' }
  const card = (messageId: string) => ({
    toBotId: 'agent-design',
    toBotName: 'Design',
    purpose: 'question' as const,
    subject: 'Empty state',
    messageId,
    client
  })

  it('keeps the row pending while in admit or after delivery failure, and shows Delivered only once confirmed', async () => {
    let delivered = false
    let hostOutcomeReads = 0
    rpcCalls.mockImplementation(async (_target, method, params) => {
      if (method === 'status.get') {
        return { hostDescriptor: { installationId: STUDIO_MAC_INSTALL } }
      }
      if (method === 'pairedServerAsks.servers') {
        return { servers: [] }
      }
      if (method === 'pairedServerAsks.list') {
        // Ask already left the held card list (e.g. moved to admit after Allow once, or failed delivery).
        return { cards: [] }
      }
      if (method === 'bots.request.outcome') {
        const onClient =
          typeof params === 'object' && params !== null && Reflect.get(params, 'onClient') === true
        if (onClient) {
          return { outcome: null, answer: null, mailIds: [] }
        }
        hostOutcomeReads += 1
        return delivered
          ? { outcome: null, answer: null, mailIds: [], chatId: 'chat-design', delivered: true }
          : { outcome: null, answer: null, mailIds: [], chatId: null }
      }
      return {}
    })

    render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={VISUAL_OWNER}>
          <NativeChatClientAskRequestCard
            card={card('msg-admit-only')}
            client={client}
            cardId="admit-0"
            timestamp={1_700_000_000_000}
          />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    // Wait for both pairedServerAsks.list and host bots.request.outcome to settle while still in admit.
    await vi.waitFor(() => expect(hostOutcomeReads).toBeGreaterThanOrEqual(1))
    await act(async () => {})
    expect(container.textContent).not.toContain('Delivered')
    expect(container.querySelector('[data-event-badge]')?.getAttribute('data-event-badge')).toBe(
      'running'
    )

    // Once delivery commits and fires chats notice, the row transitions to Delivered + done badge.
    delivered = true
    act(() => emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, { kinds: ['chats'] }))
    await vi.waitFor(() => expect(container.textContent).toContain('Delivered'))
    expect(container.querySelector('[data-event-badge]')?.getAttribute('data-event-badge')).toBe(
      'done'
    )
  })

  it('shows neutral Not answered without a failed badge for unpair notices, and Declined + failed only for real declines', async () => {
    rpcCalls.mockImplementation(async (_target, method, params) => {
      if (method === 'status.get') {
        return { hostDescriptor: { installationId: STUDIO_MAC_INSTALL } }
      }
      if (method === 'pairedServerAsks.servers') {
        return { servers: [] }
      }
      if (method === 'pairedServerAsks.list') {
        return { cards: [] }
      }
      if (method === 'bots.request.outcome') {
        const id =
          typeof params === 'object' && params !== null ? Reflect.get(params, 'messageId') : null
        if (id === 'msg-unpair-notice') {
          return { outcome: 'unanswered', answer: 'Studio Mac was unpaired.', mailIds: [] }
        }
        if (id === 'msg-real-decline') {
          return { outcome: 'dropped', answer: 'Declined on Studio Mac.', mailIds: [] }
        }
      }
      return { outcome: null, answer: null, mailIds: [] }
    })

    render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={VISUAL_OWNER}>
          <div data-case="notice">
            <NativeChatClientAskRequestCard
              card={card('msg-unpair-notice')}
              client={client}
              cardId="notice-0"
              timestamp={1_700_000_000_000}
            />
          </div>
          <div data-case="decline">
            <NativeChatClientAskRequestCard
              card={card('msg-real-decline')}
              client={client}
              cardId="decline-0"
              timestamp={1_700_000_000_000}
            />
          </div>
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )

    const notice = container.querySelector('[data-case="notice"]')!
    const decline = container.querySelector('[data-case="decline"]')!
    await vi.waitFor(() => expect(notice.textContent).toContain('Not answered'))
    expect(notice.textContent).not.toContain('Declined')
    expect(notice.querySelector('[data-event-badge]')).toBeNull()

    await vi.waitFor(() => expect(decline.textContent).toContain('Declined'))
    expect(decline.querySelector('[data-event-badge]')?.getAttribute('data-event-badge')).toBe(
      'failed'
    )
  })
})
