import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileBotAvatar } from '../../bots/MobileBotAvatar'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { MobileSessionTabMark } from './MobileSessionTabMark'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import type { MobileSessionTab } from './mobile-session-tabs'
import { mobileStructuredSessionStatusFeed } from '../native-chat/agent-session/mobile-structured-session-status-feed'
import {
  useMobileSessionTabSummaries,
  useMobileSessionTabSummaryChannel,
  usePublishTabSummaries
} from './use-mobile-session-tab-summaries'

vi.mock('react-native', () => ({
  Image: 'Image'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => ({ textSecondary: '#888888' })
}))
vi.mock('../../i18n/use-mobile-translation', () => {
  const translate = (key: string, fallback?: string) => fallback ?? key
  return { useMobileTranslation: () => translate }
})
vi.mock('../../bots/MobileBotAvatar', () => ({
  MobileBotAvatar: () => null
}))
vi.mock('../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: () => null
}))

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount())
  }
})

function agentTab(
  id: string,
  sessionId: string,
  agent: string,
  title: string
): Extract<MobileSessionTab, { type: 'agent-session' }> {
  return {
    type: 'agent-session',
    id,
    title,
    sessionId,
    agent,
    isActive: true
  }
}

function renderSummaries(
  visibleTabs: MobileSessionTab[],
  homeBot: Parameters<typeof useMobileSessionTabSummaries>[1],
  preWorkAgent: string | null = null,
  client: RpcClient | null = null
): MobileSessionTabSummary[] {
  let summaries: MobileSessionTabSummary[] = []
  function Harness() {
    summaries = useMobileSessionTabSummaries(
      {
        visibleTabs,
        terminals: [],
        client,
        activeSessionTab: visibleTabs[0] ?? null,
        activeSessionTabId: visibleTabs[0]?.id ?? null
      },
      homeBot,
      0,
      preWorkAgent
    )
    return null
  }
  act(() => {
    mounted.push(create(createElement(Harness)))
  })
  return summaries
}

function renderMark(row: MobileSessionTabSummary) {
  let renderer: ReactTestRenderer | null = null
  act(() => {
    renderer = create(createElement(MobileSessionTabMark, { row, size: 16 }))
    mounted.push(renderer)
  })
  return renderer!.root
}

function statusClient(subscribe: RpcClient['subscribe']): RpcClient {
  return {
    sendRequest: vi.fn(),
    subscribe,
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
}

it.each([300, 3000])('publishes only the changed chat without rescanning %i terminals', (count) => {
  let emit!: (frame: unknown) => void
  const client = statusClient((_, __, onFrame) => {
    emit = onFrame
    return () => {}
  })
  const release = mobileStructuredSessionStatusFeed(client).subscribe(() => {})
  const note = { sessionId: 'one', conversationName: null, forkedFrom: null }
  emit({ type: 'snapshot', sessions: [], conversationNames: [note] })
  const active = agentTab('a', 'one', 'claude', 'Claude Chat')
  let comparisons = 0
  const inventory = Array.from({ length: count }, (_, i) => String(i))
  const terminals = inventory.map((title) => ({
    title,
    isActive: false,
    get handle() {
      comparisons++
      return title
    }
  }))
  const visibleTabs: MobileSessionTab[] = [
    active,
    ...inventory.map((id) => ({
      type: 'terminal' as const,
      id,
      title: id,
      isActive: false,
      terminal: id
    }))
  ]
  const controller = {
    visibleTabs,
    terminals,
    client,
    activeSessionTab: active,
    activeSessionTabId: active.id
  }
  let channel!: ReturnType<typeof useMobileSessionTabSummaryChannel>
  let renders = 0
  function Harness({ pick }: { pick: string | null }) {
    renders++
    channel = useMobileSessionTabSummaryChannel()
    usePublishTabSummaries(channel, useMobileSessionTabSummaries(controller, null, 0, pick))
    return null
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Harness, { pick: null }))
    mounted.push(renderer)
  })
  expect(comparisons).toBe(count === 300 ? 45150 : 4501500)
  comparisons = 0
  const base = channel.get()
  const publish = vi.fn()
  const unsubscribe = channel.subscribe(publish)
  for (const pick of ['codex', null, 'codex']) {
    act(() => renderer.update(createElement(Harness, { pick })))
    const rows = channel.get()
    expect(rows[0].title).toBe(pick ? 'Codex Chat' : 'Claude Chat')
    expect(rows.every((row, i) => i === 0 || row === base[i])).toBe(true)
    if (!pick) {
      expect(rows).toBe(base)
    }
    expect(publish).toHaveBeenCalledTimes(1)
    publish.mockClear()
  }
  const before = channel.get()
  const beforeRenders = renders
  act(() =>
    emit({
      type: 'snapshot',
      sessions: [],
      conversationNames: [{ ...note, namingError: { message: 'Failed', failedAt: 1 } }]
    })
  )
  expect(renders).toBe(beforeRenders)
  expect(channel.get()).toBe(before)
  expect(publish).not.toHaveBeenCalled()
  act(() =>
    emit({
      type: 'snapshot',
      sessions: [],
      conversationNames: [
        { ...note, conversationName: 'Claude Chat', conversationNameSource: 'user' }
      ]
    })
  )
  expect(channel.get()[0]).toMatchObject({ title: 'Claude Chat', agentId: 'codex' })
  expect(publish).toHaveBeenCalledTimes(1)
  expect(comparisons).toBe(0)
  unsubscribe()
  release()
})

it('previews only the active, unnamed pre-work chat and preserves fork and rename provenance', () => {
  const active = agentTab('a', 'one', 'claude', 'Claude Chat')
  const other = agentTab('b', 'two', 'claude', 'Claude Chat')
  const preview = (
    conversationName: string | null,
    tab = active,
    pick: string | null = 'codex'
  ) => {
    const client = statusClient((_, __, emit) => {
      emit({
        type: 'snapshot',
        sessions: [],
        conversationNames: [
          {
            sessionId: 'one',
            conversationName,
            forkedFrom: null,
            ...(conversationName && { conversationNameSource: 'user' })
          }
        ]
      })
      return () => {}
    })
    return renderSummaries([tab, other], null, pick, client)
  }
  expect(preview(null)).toMatchObject([
    { title: 'Codex Chat', agentId: 'codex' },
    { title: 'Claude Chat', agentId: 'claude' }
  ])
  expect(preview('Claude Chat')[0].title).toBe('Claude Chat')
  expect(preview('Notes', { ...active, title: 'Notes' })[0].title).toBe('Notes')
  expect(renderSummaries([active], null, 'codex')[0].title).toBe('Claude Chat')
  const original = { title: 'Claude Chat', agentId: 'claude' }
  expect(preview(null, active, null)[0]).toMatchObject(original)
  expect(preview(null, { ...active, forked: true })[0]).toMatchObject(original)
})

describe('Mobile Home chat tab mark', () => {
  it('marks the bot Home chat with the bot avatar instead of the agent harness icon', () => {
    const [summary] = renderSummaries(
      [agentTab('tab-home', 'sess-home', 'antigravity', 'Chat')],
      {
        id: 'bot-1',
        name: 'Main Bot',
        avatar: 'mascot:A1',
        avatarColor: '#3b82f6',
        chatSessionId: 'sess-home'
      },
      'codex'
    )

    expect(summary.title).toBe('Home')
    expect(summary.botAvatar).toEqual({ kind: 'mascot', id: 'A1', color: '#3b82f6' })

    const root = renderMark(summary)
    const botAvatar = root.findByType(MobileBotAvatar)
    expect(botAvatar.props.avatar).toEqual({ kind: 'mascot', id: 'A1', color: '#3b82f6' })
    expect(botAvatar.props.size).toBe(16)
    expect(root.findAllByType(MobileAgentIcon)).toHaveLength(0)
  })

  it('falls back to the bot initial when no custom avatar is set on the Home chat', () => {
    const [summary] = renderSummaries([agentTab('tab-home', 'sess-home', 'antigravity', 'Chat')], {
      id: 'bot-2',
      name: 'Main Bot',
      avatar: null,
      chatSessionId: 'sess-home'
    })

    expect(summary.botAvatar).toEqual({ kind: 'text', text: 'M' })

    const root = renderMark(summary)
    const botAvatar = root.findByType(MobileBotAvatar)
    expect(botAvatar.props.avatar).toEqual({ kind: 'text', text: 'M' })
    expect(root.findAllByType(MobileAgentIcon)).toHaveLength(0)
  })

  it('keeps side chats and non-bot chats showing their agent harness icon', () => {
    const [sideChat] = renderSummaries(
      [agentTab('tab-side', 'sess-side', 'codex', 'Refactor parser')],
      {
        id: 'bot-1',
        name: 'Main Bot',
        avatar: 'mascot:A1',
        chatSessionId: 'sess-home'
      }
    )
    const [regularChat] = renderSummaries(
      [agentTab('tab-regular', 'sess-regular', 'antigravity', 'Debug layout')],
      null
    )

    expect(sideChat.botAvatar).toBeUndefined()
    expect(regularChat.botAvatar).toBeUndefined()

    const sideRoot = renderMark(sideChat)
    expect(sideRoot.findByType(MobileAgentIcon).props.agentId).toBe('codex')
    expect(sideRoot.findAllByType(MobileBotAvatar)).toHaveLength(0)

    const regularRoot = renderMark(regularChat)
    expect(regularRoot.findByType(MobileAgentIcon).props.agentId).toBe('antigravity')
    expect(regularRoot.findAllByType(MobileBotAvatar)).toHaveLength(0)
  })
})
