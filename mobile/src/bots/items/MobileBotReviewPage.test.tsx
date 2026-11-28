import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { documentQueryClient } from '../../test-support/rpc-recording/react-mounting/hook-mount'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import type { BotChatTreeChat } from '../../../../src/shared/bots/bot-chat-tree'
import type {
  AgentJournalPromptOption,
  AgentJournalRenderItem
} from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { ScriptedRpcTransport } from '../../test-support/rpc-recording/scripted-transport/scripted-rpc-transport'
import type { PhoneAsk } from './phone-needs-you-asks'
import type { PhoneBotItems } from './use-phone-bot-items'
import { MobileBotReviewPage } from './MobileBotReviewPage'

type ReviewHost = {
  // The session's live state; a test replaces it to play the host moving on.
  state: { current: StructuredAgentSessionState }
  mutations: { method: string; fields: Record<string, unknown> }[]
  comments: unknown[][]
  item: { item: BotItem; events: BotItemEvent[] }
}
const host = vi.hoisted((): { now: ReviewHost | null } => ({ now: null }))
const reviewHost = (): ReviewHost => {
  if (!host.now) {
    throw new Error('host not set')
  }
  return host.now
}

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Keyboard: { dismiss: () => {} },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  Linking: { openURL: () => Promise.resolve() },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  PanResponder: { create: (handlers: unknown) => ({ panHandlers: handlers }) }
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronDown: 'ChevronDown',
  ShieldQuestion: 'ShieldQuestion',
  X: 'X'
}))
vi.mock(
  '../../session/native-chat/transcript/message-content/MobileNativeChatQuestionText',
  async () => {
    const React = await import('react')
    return {
      MobileNativeChatQuestionText: ({ content }: { content: string }) =>
        React.createElement('Text', null, content)
    }
  }
)
vi.mock('../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: 'MobileNativeChatMarkdown'
}))
vi.mock('../../components/composer-input/MessageBox', () => ({ MessageBox: 'MessageBox' }))
vi.mock(
  '../../session/native-chat/input/session-options/MobileNativeChatOptionPreviewSheet',
  () => ({ MobileNativeChatOptionPreviewSheet: 'OptionPreviewSheet' })
)
vi.mock('../../session/native-chat/input/prompts/MobileNativeChatUrlRequest', () => ({
  MobileNativeChatUrlTarget: 'MobileNativeChatUrlTarget',
  canOpenUrlRequestPage: () => false,
  openUrlRequestPage: () => {}
}))
vi.mock('../../components/host-connection/host-protocol-gates-context', async () => {
  const { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } =
    await import('../../../../src/shared/agent-session/view/agent-session-attention-capabilities')
  return {
    useOptionalHostProtocolGates: () => ({
      hostCapabilities: [AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY]
    })
  }
})
// The host's reads, played from `host`; the writes below are the RPC edge the page answers through.
vi.mock('../../session/native-chat/agent-session/use-mobile-structured-agent-state', () => ({
  useMobileStructuredAgentState: () => ({
    state: reviewHost().state.current,
    stateRef: reviewHost().state,
    savedAt: null
  })
}))
vi.mock(
  '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    requestStructuredAgentSessionMutation: async (args: {
      method: string
      fields: Record<string, unknown>
    }) => {
      reviewHost().mutations.push({ method: args.method, fields: args.fields })
      return { status: 'accepted', value: { ok: true }, cursor: null }
    }
  })
)
vi.mock('./use-phone-bot-item-view', () => ({
  usePhoneBotItemView: () => ({
    item: reviewHost().item.item,
    events: reviewHost().item.events,
    hasEarlier: false,
    failed: false,
    notFound: false,
    loadEarlier: () => {},
    retry: () => {}
  })
}))
vi.mock('./use-phone-bot-item-pending-comments', () => ({
  usePhoneBotItemPendingComments: () => ({
    shown: [],
    send: (...args: unknown[]) => reviewHost().comments.push(args)
  })
}))

const approvalItem = (
  itemId: string,
  revision: number,
  tool: string,
  options: AgentJournalPromptOption[] = [
    { id: 'allow-once', label: 'Allow', intent: 'allow_once' },
    { id: 'reject-once', label: 'Deny', intent: 'reject_once' }
  ]
): AgentJournalRenderItem => ({
  itemId,
  revision,
  sequence: revision,
  observedAt: 1,
  body: {
    kind: 'approval',
    title: `Run ${tool}?`,
    toolName: tool,
    detail: null,
    options,
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
})

const sessionWaitingOn = (prompt: AgentJournalRenderItem): StructuredAgentSessionState => ({
  ...EMPTY_STRUCTURED_AGENT_SESSION,
  status: 'ready',
  fence: 7,
  items: [prompt],
  currentRequests: [prompt],
  actionablePromptIds: [prompt.itemId]
})

const chat: BotChatTreeChat = {
  chatId: 'chat-1',
  title: 'Deploy chat',
  origin: 'home',
  live: 'needs-you',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0
}

const chatAsk: PhoneAsk = {
  key: 'chat-1',
  approval: true,
  title: 'Deploy chat',
  worker: null,
  number: null,
  tool: { name: 'Shell', input: null },
  question: null,
  at: 1,
  open: { chat }
}

const askEvent: BotItemEvent = {
  id: 'e1',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
  data: {
    text: 'Which branch?',
    ask: {
      questions: [{ prompt: 'Which branch?', options: [{ label: 'main' }, { label: 'release' }] }]
    }
  },
  at: 1
}
const botQuestion: BotItem = makeTestBotItem(1, { status: 'needs_you', waitingAsk: 'e1' })

const items = (list: BotItem[], error: string | null = null): PhoneBotItems => ({
  read: { items: list, counts: {}, seenEventId: '' },
  items: [],
  error,
  retry: () => {},
  currentReads: 1,
  loadMoreClosed: null,
  closedEnded: true
})

let tree: ReactTestRenderer | null = null
let queries: ReturnType<typeof documentQueryClient> | null = null

beforeEach(() => {
  host.now = {
    state: { current: sessionWaitingOn(approvalItem('approval-1', 3, 'Shell')) },
    mutations: [],
    comments: [],
    item: { item: botQuestion, events: [askEvent] }
  }
})

afterEach(async () => {
  if (tree) {
    const shown = tree
    act(() => shown.unmount())
    tree = null
  }
  await queries?.end()
  queries = null
})

function render(asks: PhoneAsk[], list: PhoneBotItems): void {
  const element = createElement(MobileBotReviewPage, {
    asks,
    items: list,
    client: new ScriptedRpcTransport().client,
    hostKey: 'host-a',
    hostId: 'host-a',
    hostName: 'Studio',
    botId: 'bot-a',
    botName: 'Orca bot',
    reads: 1,
    online: true,
    showToast: () => {},
    onBack: () => {},
    onOpenChat: () => {},
    onOpenItem: () => {}
  })
  if (tree) {
    act(() => tree!.update(queries!.wrap(element)))
    return
  }
  queries = documentQueryClient()
  act(() => {
    tree = create(queries!.wrap(element))
  })
}

// Mocked native leaves render as host strings.
const isHost = (node: { type: unknown }, name: string): boolean => node.type === name
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const shows = (text: string): boolean =>
  tree!.root.findAll((node) => isHost(node, 'Text') && textOf(node) === text).length > 0
const swipes = (): ReactTestInstance[] =>
  tree!.root.findAll((node) => node.props.testID === 'binary-swipe-target')
const press = (label: string): void => {
  const button = tree!.root.find(
    (node) => isHost(node, 'Pressable') && textOf(node) === label && !node.props.disabled
  )
  act(() => button.props.onPress())
}
// Both gestures land on the card shown before either reply returns, like a fast double swipe.
async function swipeTwice(first: number, second: number): Promise<void> {
  const target = swipes()[0]!
  await act(async () => {
    target.props.onPanResponderRelease(null, { dx: first, dy: 0 })
    target.props.onPanResponderRelease(null, { dx: second, dy: 0 })
  })
}

it('answers a chat approval and a bot question from one host one at a time, each exactly once', async () => {
  render([chatAsk], items([botQuestion]))
  expect(shows('1/2')).toBe(true)
  expect(shows('Deploy chat')).toBe(true)
  expect(swipes()).toHaveLength(1)

  await swipeTwice(120, -120)
  expect(reviewHost().mutations).toHaveLength(1)
  expect(reviewHost().mutations[0]).toMatchObject({
    method: 'agentSession.respondToApproval',
    fields: { itemId: 'approval-1', expectedRevision: 3, optionId: 'allow-once' }
  })

  press('Next')
  expect(shows('2/2')).toBe(true)
  expect(reviewHost().item.item).toBe(botQuestion)
  await swipeTwice(-120, 120)
  expect(reviewHost().comments).toHaveLength(1)
  expect(reviewHost().comments[0]![0]).toBe('release')
  // The answer names the ask it was picked on, so the host refuses it once that ask is replaced.
  expect(JSON.stringify(reviewHost().comments[0])).toContain('e1')
  expect(reviewHost().mutations).toHaveLength(1)
})

it('sends nothing from a card whose request the host has replaced before the swipe lands', async () => {
  render([chatAsk], items([]))
  // The host moves on to a new request while the old card is still on screen.
  reviewHost().state.current = sessionWaitingOn(approvalItem('approval-2', 1, 'Write'))
  await swipeTwice(120, 120)
  expect(reviewHost().mutations).toHaveLength(0)
})

it('keeps a non-binary request on its existing answers and leaves items out after a failed read', async () => {
  reviewHost().state.current = sessionWaitingOn(
    approvalItem('approval-1', 3, 'Shell', [
      { id: 'allow-once', label: 'Allow', intent: 'allow_once' },
      { id: 'allow-always', label: 'Always allow', intent: 'allow_always' },
      { id: 'reject-once', label: 'Deny', intent: 'reject_once' }
    ])
  )
  render([chatAsk], items([botQuestion], 'offline'))
  expect(shows('1/1')).toBe(true)
  expect(swipes()).toHaveLength(0)
  expect(tree!.root.findAll((node) => node.props.label === 'Always allow')).not.toHaveLength(0)
})
