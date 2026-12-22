import { createElement, type ReactNode } from 'react'
import { Pressable } from 'react-native'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupTurn } from '../../../src/shared/bots/bot-group'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { MobileBotGroupTurn, type MobileBotGroupSession } from './MobileBotGroupTurns'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  AppState: { addEventListener: () => ({ remove() {} }) },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ''))
}))
vi.mock('../hooks/use-now', () => ({ useNow: () => 1_700_000_000_000 }))
vi.mock('../session/native-chat/agent-session/use-mobile-structured-agent-session', () => ({
  useMobileStructuredAgentSession: () => {
    throw new Error('unexpected session hook')
  }
}))
vi.mock('./MobileBotAvatar', () => ({
  MobileBotAvatar: (props: Record<string, unknown>) =>
    createElement('View', { testID: 'mock-bot-avatar', ...props })
}))
vi.mock('./MobileBotGroupPeerRequestLine', () => ({ MobileBotGroupPeerRequestLine: () => null }))
vi.mock('../session/native-chat/visual/MobileNativeChatVisual', () => ({
  useMobileNativeChatVisualRenderer: () => ({})
}))
vi.mock(
  '../session/native-chat/transcript/projection/use-mobile-native-chat-message-detail',
  () => ({
    useMobileNativeChatMessageDetail: (messages: unknown) => ({ messages, detail: {} })
  })
)
vi.mock(
  '../session/native-chat/transcript/message-actions/MobileNativeChatRowOverlaysHost',
  () => ({
    MobileNativeChatRowOverlaysHost: ({ children }: { children: ReactNode }) => children
  })
)
vi.mock('../session/native-chat/transcript/messages/MobileNativeChatMessage', () => ({
  MobileNativeChatMessage: ({
    message
  }: {
    message: { id: string; blocks: { text?: string; name?: string }[] }
  }) =>
    createElement(
      'Message',
      { id: message.id },
      message.blocks.map((block) => block.text ?? block.name ?? '').join(' ')
    )
}))
vi.mock('../session/native-chat/transcript/messages/MobileNativeChatMessageTime', () => ({
  MobileNativeChatMessageTime: () => null
}))

function createStubClient(
  handler: (
    method: string,
    params: unknown,
    options?: { signal?: AbortSignal; failWhenDisconnected?: boolean }
  ) => Promise<RpcResponse>
): RpcClient {
  return {
    sendRequest: vi.fn(handler),
    subscribe: () => () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    updateTerminalSubscriptionViewport: () => {},
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

function makeTurn(overrides: Partial<BotGroupTurn> = {}): BotGroupTurn {
  return {
    botId: 'bot-1',
    botName: 'Atlas',
    avatar: null,
    sessionId: 'session-1',
    agent: 'codex',
    operationId: 'op-1',
    ...overrides
  }
}

function collectText(renderer: ReactTestRenderer): string[] {
  const out: string[] = []
  const visit = (node: ReactTestInstance | string) => {
    if (typeof node === 'string') {
      if (node.trim()) {
        out.push(node)
      }
      return
    }
    for (const child of node.children) {
      visit(child)
    }
  }
  visit(renderer.root)
  return out
}

function findHeaderToggle(renderer: ReactTestRenderer): ReactTestInstance | undefined {
  return renderer.root
    .findAllByType(Pressable)
    .find((node) => node.props.accessibilityState?.expanded !== undefined)
}

function hasStopButton(renderer: ReactTestRenderer): boolean {
  return renderer.root
    .findAllByType(Pressable)
    .some((node) => String(node.props.accessibilityLabel ?? '').startsWith('Stop '))
}

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  while (mounted.length > 0) {
    const renderer = mounted.pop()
    act(() => {
      renderer?.unmount()
    })
  }
})

function renderTurn(
  turn: BotGroupTurn,
  options: {
    client?: RpcClient
    groupId?: string
    threadId?: string
    hostKey?: string
    visible?: boolean
    session?: {
      groupTurnItems: MobileBotGroupSession['groupTurnItems']
      queued: Pick<MobileBotGroupSession['queued'], 'holds' | 'pauseHolds'>
      resume: MobileBotGroupSession['resume']
    }
  } = {}
): ReactTestRenderer {
  const client =
    options.client ?? createStubClient(async () => ({ id: 'r1', ok: true, result: { items: [] } }))
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(
      createElement(MobileBotGroupTurn, {
        groupId: options.groupId ?? 'group-1',
        threadId: options.threadId,
        turn,
        client,
        hostKey: options.hostKey,
        visible: options.visible ?? true,
        session: options.session,
        fontScale: 1,
        onStop: () => {},
        onReply: () => {}
      })
    )
  })
  mounted.push(renderer)
  return renderer
}

function makeSessionWithItems(items: AgentJournalRenderItem[]): {
  groupTurnItems: MobileBotGroupSession['groupTurnItems']
  queued: Pick<MobileBotGroupSession['queued'], 'holds' | 'pauseHolds'>
  resume: MobileBotGroupSession['resume']
} {
  return {
    queued: { holds: () => false, pauseHolds: () => false },
    resume: { pending: false, press: () => {} },
    groupTurnItems: () => items
  }
}

describe('MobileBotGroupTurn ended turns', () => {
  it('renders all saved end states without falling back to Starting…', () => {
    const finished = renderTurn(
      makeTurn({ outcome: 'success', durationMs: 12_000, reply: 'Finished report.' })
    )
    expect(collectText(finished)).toContain('Worked for 12s')
    expect(collectText(finished)).toContain('Finished report.')
    expect(collectText(finished)).not.toContain('Starting…')
    expect(hasStopButton(finished)).toBe(false)

    const stopped = renderTurn(
      makeTurn({ operationId: 'op-2', outcome: 'cancellation', durationMs: 5_000, reply: null })
    )
    expect(collectText(stopped)).toContain('Interrupted after 5s')
    expect(collectText(stopped)).toContain('Stopped before replying')
    expect(collectText(stopped)).not.toContain('Starting…')
    expect(hasStopButton(stopped)).toBe(false)

    const failed = renderTurn(
      makeTurn({ operationId: 'op-3', outcome: 'failure', durationMs: 8_000, reply: null })
    )
    expect(collectText(failed)).toContain('Failed after 8s')
    expect(collectText(failed)).toContain('Ended without a reply')
    expect(collectText(failed)).not.toContain('Starting…')
    expect(hasStopButton(failed)).toBe(false)

    const noDuration = renderTurn(
      makeTurn({ operationId: 'op-4', reply: 'Saved without duration.' })
    )
    expect(collectText(noDuration)).toContain('Ended')
    expect(collectText(noDuration)).toContain('Saved without duration.')
    expect(collectText(noDuration)).not.toContain('Starting…')

    const starting = renderTurn(makeTurn({ operationId: 'op-5' }))
    expect(collectText(starting)).toContain('Starting…')
    expect(hasStopButton(starting)).toBe(true)
  })

  it('fetches bots.groups.turnRows once on expand and reuses the loaded rows on re-expand', async () => {
    const turnRows: AgentJournalRenderItem[] = [
      {
        itemId: 'turn-1',
        revision: 1,
        sequence: 10,
        observedAt: 1_000,
        body: {
          kind: 'turn',
          turnId: 't-1',
          state: 'completed',
          outcome: 'success',
          startedAt: 1_000,
          completedAt: 13_000,
          durationMs: 12_000
        }
      },
      {
        itemId: 'tool-1',
        revision: 1,
        sequence: 11,
        observedAt: 2_000,
        body: {
          kind: 'tool-call',
          name: 'ReadFile',
          input: {},
          state: 'completed'
        }
      },
      {
        itemId: 'msg-1',
        revision: 1,
        sequence: 12,
        observedAt: 13_000,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Finished report.' }]
        }
      }
    ]
    const client = createStubClient(async () => ({
      id: 'r1',
      ok: true,
      result: { items: turnRows }
    }))

    const renderer = renderTurn(
      makeTurn({ outcome: 'success', durationMs: 12_000, reply: 'Finished report.' }),
      { client, groupId: 'group-1', threadId: 'thread-7' }
    )
    const toggle = findHeaderToggle(renderer)
    expect(toggle).toBeDefined()

    await act(async () => {
      toggle!.props.onPress()
      await Promise.resolve()
    })

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(client.sendRequest).toHaveBeenCalledWith(
      'bots.groups.turnRows',
      { groupId: 'group-1', threadId: 'thread-7', operationId: 'op-1' },
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        failWhenDisconnected: true
      })
    )
    expect(collectText(renderer)).toContain('ReadFile')

    // Collapse then re-expand: must not re-fetch.
    await act(async () => {
      findHeaderToggle(renderer)!.props.onPress()
    })
    await act(async () => {
      findHeaderToggle(renderer)!.props.onPress()
      await Promise.resolve()
    })
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('aborts an in-flight turnRows fetch when hidden or collapsed and ignores late results', async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveResponse!: (response: RpcResponse) => void
    const client = createStubClient(
      (_method, _params, options) =>
        new Promise<RpcResponse>((resolve) => {
          capturedSignal = options?.signal
          resolveResponse = resolve
        })
    )

    const turn = makeTurn({ outcome: 'success', durationMs: 4_000, reply: 'Done.' })
    const renderer = renderTurn(turn, { client, visible: true })

    act(() => {
      findHeaderToggle(renderer)!.props.onPress()
    })
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(capturedSignal?.aborted).toBe(false)

    // Room goes to background / disconnected: in-flight fetch must abort.
    act(() => {
      renderer.update(
        createElement(MobileBotGroupTurn, {
          groupId: 'group-1',
          turn,
          client,
          visible: false,
          fontScale: 1,
          onStop: () => {},
          onReply: () => {}
        })
      )
    })
    expect(capturedSignal?.aborted).toBe(true)
    expect(findHeaderToggle(renderer)?.props.accessibilityState?.expanded).toBe(false)

    // Tapping expand while hidden/disconnected must not stick open.
    act(() => {
      findHeaderToggle(renderer)!.props.onPress()
    })
    expect(findHeaderToggle(renderer)?.props.accessibilityState?.expanded).toBe(false)
    expect(client.sendRequest).toHaveBeenCalledTimes(1)

    // Late resolution after abort must not populate rows.
    await act(async () => {
      resolveResponse({
        id: 'r1',
        ok: true,
        result: {
          items: [
            {
              itemId: 'tool-late',
              revision: 1,
              sequence: 11,
              observedAt: 2_000,
              body: { kind: 'tool-call', name: 'LateTool', input: {}, state: 'completed' }
            }
          ]
        }
      })
      await Promise.resolve()
    })
    expect(collectText(renderer)).not.toContain('LateTool')
  })

  it('recovers full turn rows when the journal only has partial rows and retains them across later partial snapshots', async () => {
    const partialTool: AgentJournalRenderItem = {
      itemId: 'tool-partial',
      revision: 1,
      sequence: 11,
      observedAt: 2_000,
      body: { kind: 'tool-call', name: 'PartialTool', input: {}, state: 'completed' }
    }
    const fullTurnRows: AgentJournalRenderItem[] = [
      {
        itemId: 'turn-1',
        revision: 1,
        sequence: 10,
        observedAt: 1_000,
        body: {
          kind: 'turn',
          turnId: 't-1',
          state: 'completed',
          outcome: 'success',
          startedAt: 1_000,
          completedAt: 13_000,
          durationMs: 12_000
        }
      },
      partialTool,
      {
        itemId: 'msg-full',
        revision: 1,
        sequence: 12,
        observedAt: 13_000,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Complete recovered report.' }]
        }
      }
    ]
    const client = createStubClient(async () => ({
      id: 'r1',
      ok: true,
      result: { items: fullTurnRows }
    }))
    const turn = makeTurn({
      outcome: 'success',
      durationMs: 12_000,
      reply: 'Complete recovered report.'
    })

    const renderer = renderTurn(turn, {
      client,
      session: makeSessionWithItems([partialTool])
    })

    await act(async () => {
      findHeaderToggle(renderer)!.props.onPress()
      await Promise.resolve()
    })

    expect(client.sendRequest).toHaveBeenCalledTimes(1)
    expect(collectText(renderer)).toContain('Complete recovered report.')

    // Subsequent partial session snapshot (no settled turn row) must not discard recovered rows.
    const laterPartial: AgentJournalRenderItem = {
      itemId: 'msg-commentary',
      revision: 1,
      sequence: 11,
      observedAt: 2_500,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Earlier commentary only.' }]
      }
    }
    act(() => {
      renderer.update(
        createElement(MobileBotGroupTurn, {
          groupId: 'group-1',
          turn,
          client,
          visible: true,
          session: makeSessionWithItems([laterPartial]),
          fontScale: 1,
          onStop: () => {},
          onReply: () => {}
        })
      )
    })
    expect(collectText(renderer)).toContain('Complete recovered report.')
    expect(collectText(renderer)).not.toContain('Earlier commentary only.')
  })

  it('draws a rebuilt turn upload only from its room host', () => {
    const turn = makeTurn({ botId: 'twin-1', botName: 'Scout', avatar: 'upload:v1' })
    const avatarOf = (hostKey?: string) =>
      renderTurn(turn, { hostKey }).root.findByProps({ testID: 'mock-bot-avatar' }).props.avatar
    expect(avatarOf('host-room\nlocal')).toEqual({
      kind: 'upload',
      hostKey: 'host-room\nlocal',
      botId: 'twin-1',
      avatar: 'upload:v1',
      text: 'S'
    })
    expect(avatarOf()).toEqual({ kind: 'text', text: 'S' })
  })
})
