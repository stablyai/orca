// @vitest-environment happy-dom
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotCatalogModule from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type {
  BotGroup,
  BotGroupDisplayPlacement,
  BotGroupMessage
} from '../../../../shared/bots/bot-group'
import type { BotGroupTranscript } from '../../../../shared/bots/bot-group-transcript'
import type { BotGroupSession } from './BotGroupSessionReader'
import { NativeChatComposerEditorOwner } from '../native-chat/composer/editor/native-chat-composer-editor-owner'
import { clearNativeChatComposerDraftsForTests } from '../native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../native-chat/drafts/native-chat-composer-draft-storage'

const ROOM_A = 'group-room-a'
const ROOM_B = 'group-room-b'

const roomA: BotGroup = {
  id: ROOM_A,
  name: 'Room A',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: '/work/room-a',
  folderWorkspaceId: 'w-room-a',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'bot-release', sessionId: 'sess-a-release' },
    { botId: 'bot-reviewer', sessionId: 'sess-a-reviewer' }
  ]
}

const roomB: BotGroup = {
  id: ROOM_B,
  name: 'Room B',
  hostId: 'local',
  revision: 1,
  createdAt: 2,
  folder: '/work/room-b',
  folderWorkspaceId: 'w-room-b',
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'bot-release', sessionId: 'sess-b-release' }]
}

const testBots: readonly Bot[] = [
  {
    id: 'bot-release',
    name: 'Release Bot',
    hostId: 'local',
    folder: 'release-bot',
    folderWorkspaceId: 'w-r',
    agent: 'claude',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'bot-reviewer',
    name: 'Code Reviewer',
    hostId: 'local',
    folder: 'code-reviewer',
    folderWorkspaceId: 'w-c',
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
]

type RpcHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>

function readDisplayPlacement(value: unknown): BotGroupDisplayPlacement | undefined {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return undefined
  }
  if (value.kind === 'root') {
    return { kind: 'root' }
  }
  if (value.kind === 'attach' && 'messageId' in value && typeof value.messageId === 'string') {
    const operationId =
      'operationId' in value && typeof value.operationId === 'string'
        ? value.operationId
        : undefined
    return { kind: 'attach', messageId: value.messageId, ...(operationId ? { operationId } : {}) }
  }
  return undefined
}

const harnessState = vi.hoisted(
  (): {
    rpc: RpcHandler | null
    workingSessions: Set<string>
    botsChangedListeners: Set<(hostId: string, scope: unknown) => void>
  } => ({
    rpc: null,
    workingSessions: new Set<string>(),
    botsChangedListeners: new Set<(hostId: string, scope: unknown) => void>()
  })
)

vi.mock('@/lib/bot-group-list', () => ({ useBotGroups: () => [roomA, roomB] }))
vi.mock('@/lib/bot-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof BotCatalogModule>()
  return { ...actual, useBots: () => testBots }
})
vi.mock('@/lib/bot-group-rpc', () => ({
  callBotGroupRpc: vi.fn(async (_ref: unknown, method: string, params: Record<string, unknown>) => {
    if (!harnessState.rpc) {
      throw new Error(`No RPC handler registered for ${method}`)
    }
    return harnessState.rpc(method, params)
  })
}))
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  botTarget: () => ({ kind: 'local' }),
  callBotRpc: vi.fn(async (_group: unknown, method: string, params: Record<string, unknown>) => {
    if (!harnessState.rpc) {
      throw new Error(`No RPC handler registered for ${method}`)
    }
    return harnessState.rpc(method, params)
  })
}))
vi.mock('@/lib/bots-changed-window-event', () => ({
  onBotsChanged: (listener: (hostId: string, scope: unknown) => void) => {
    harnessState.botsChangedListeners.add(listener)
    return () => {
      harnessState.botsChangedListeners.delete(listener)
    }
  }
}))
vi.mock('./use-bot-group-room-read', () => ({ useBotGroupRoomRead: () => {} }))
vi.mock('./BotGroupSessionReader', () => ({
  BotGroupSessionReader: ({
    turn,
    report
  }: {
    turn: { sessionId: string }
    report: (sessionId: string, session: BotGroupSession | null) => void
  }) => {
    const isWorking = harnessState.workingSessions.has(turn.sessionId)
    useEffect(() => {
      if (isWorking) {
        const fakeSession: unknown = {
          isWorking: true,
          submissions: [],
          queuedMessages: { holds: () => false },
          capturePresentation: () => () => true
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotGroupChat reads only isWorking/submissions/queuedMessages/capturePresentation in this test.
        report(turn.sessionId, fakeSession as BotGroupSession)
      }
      return () => report(turn.sessionId, null)
    }, [isWorking, report, turn.sessionId])
    return null
  }
}))
vi.mock('./BotGroupTranscriptOwner', () => ({
  BotGroupTranscriptOwner: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBotGroupFileContexts: () => new Map()
}))
vi.mock('./use-bot-group-room-links', () => ({
  useBotGroupLinkContextFor: () => () => null
}))
vi.mock('./BotGroupApprovalDock', () => ({ BotGroupApprovalDock: () => null }))
vi.mock('../native-chat/use-native-chat-surface', () => ({
  useNativeChatSurface: (args: { onKeyDown?: React.KeyboardEventHandler<HTMLDivElement> }) => ({
    onLinkClick: vi.fn(),
    requestLinkActions: vi.fn(),
    rootRef: { current: null },
    rootProps: { onKeyDown: args.onKeyDown }
  })
}))
vi.mock('../native-chat/NativeChatSurface', () => ({
  NativeChatSurface: ({
    children,
    surface,
    working: _working,
    ...rest
  }: {
    children: React.ReactNode
    surface: { rootProps?: { onKeyDown?: React.KeyboardEventHandler<HTMLDivElement> } }
    working?: boolean
    [key: string]: unknown
  }) => (
    <div {...rest} onKeyDown={surface.rootProps?.onKeyDown}>
      {children}
    </div>
  ),
  NativeChatSurfaceFindBar: () => null
}))
vi.mock('../native-chat/NativeChatTranscriptViewport', () => ({
  NativeChatTranscriptViewport: ({
    scrollRef,
    children,
    overlays
  }: {
    scrollRef: React.RefObject<HTMLDivElement | null>
    children: React.ReactNode
    overlays?: React.ReactNode
  }) => (
    <div>
      {overlays}
      <div ref={scrollRef} data-testid="room-scroller">
        {children}
      </div>
    </div>
  )
}))
vi.mock('../native-chat/NativeChatTranscriptColumn', () => ({
  NativeChatTranscriptColumn: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))

import { BotGroupChat } from './BotGroupChat'

function baseTranscript(
  group: BotGroup,
  messages: BotGroupMessage[],
  hasEarlier = false
): BotGroupTranscript {
  return { group, messages, hasEarlier }
}

function sampleMessages(groupId: string): BotGroupMessage[] {
  return [
    {
      id: `${groupId}-msg-1`,
      sequence: 10,
      groupId,
      createdAt: 1_700_000_000_000,
      text: 'Shared release question',
      author: { kind: 'owner' },
      turns: [
        {
          operationId: `${groupId}-op-1`,
          botId: 'bot-release',
          botName: 'Release Bot',
          avatar: null,
          agent: 'claude',
          sessionId: groupId === ROOM_A ? 'sess-a-release' : 'sess-b-release',
          reply: 'Release builds are staged.',
          outcome: 'success',
          durationMs: 1200
        },
        ...(groupId === ROOM_A
          ? [
              {
                operationId: `${groupId}-op-2`,
                botId: 'bot-reviewer',
                botName: 'Code Reviewer',
                avatar: null,
                agent: 'codex' as const,
                sessionId: 'sess-a-reviewer',
                reply: 'Backfill lock needs chunking.',
                outcome: 'success' as const,
                durationMs: 1400
              }
            ]
          : [])
      ]
    }
  ]
}

function mountedEditor(container: HTMLElement): { textbox: HTMLElement; editor: Editor } {
  const textbox = within(container).getByRole('textbox')
  if (!('editor' in textbox) || !(textbox.editor instanceof Editor)) {
    throw new Error('Real NativeChatPromptEditor not mounted')
  }
  return { textbox, editor: textbox.editor }
}

beforeEach(async () => {
  harnessState.rpc = null
  harnessState.workingSessions.clear()
  harnessState.botsChangedListeners.clear()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  clearNativeChatComposerDraftsForTests()
})

describe('BotGroupChat reply lifecycle CodeRabbit remediations', () => {
  it('id=4891539504: Escape in focused composer cancels group reply banner before interrupting working bots', async () => {
    const stopCalls: unknown[] = []
    harnessState.workingSessions.add('sess-a-release')
    harnessState.rpc = async (method, params) => {
      if (method === 'bots.groups.read') {
        return baseTranscript(roomA, sampleMessages(ROOM_A))
      }
      if (method === 'bots.groups.stop') {
        stopCalls.push(params)
        return { results: [{ ok: true }] }
      }
      throw new Error(`Unexpected RPC ${method}`)
    }

    const view = render(
      <TooltipProvider>
        <NativeChatComposerEditorOwner>
          <BotGroupChat roomId={ROOM_A} tabId="tab-a" isVisible isFocusedGroup />
        </NativeChatComposerEditorOwner>
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(
        view.container.querySelector(`[data-thread-node-id="turn:${ROOM_A}-op-2"]`)
      ).not.toBeNull()
    })

    const secondTurn = view.container.querySelector<HTMLElement>(
      `[data-thread-node-id="turn:${ROOM_A}-op-2"]`
    )!
    fireEvent.click(within(secondTurn).getByRole('button', { name: /Reply to Code Reviewer/i }))

    const { textbox } = mountedEditor(view.container)
    await waitFor(() => {
      expect(view.container.querySelector('[data-bot-group-reply-banner]')).not.toBeNull()
      expect(document.activeElement).toBe(textbox)
    })

    // First Escape in focused composer: cancels the reply banner, does NOT interrupt working bots.
    fireEvent.keyDown(textbox, { key: 'Escape' })
    await waitFor(() => {
      expect(view.container.querySelector('[data-bot-group-reply-banner]')).toBeNull()
    })
    expect(stopCalls).toHaveLength(0)

    // Second Escape in focused composer (no reply banner left): interrupts working bots.
    fireEvent.keyDown(textbox, { key: 'Escape' })
    await waitFor(() => {
      expect(stopCalls).toHaveLength(1)
    })

    // Picker dismissal priority: with reply banner active + @ mention picker open, first Escape
    // dismisses the picker while keeping the banner and without interrupting working bots.
    fireEvent.click(within(secondTurn).getByRole('button', { name: /Reply to Code Reviewer/i }))
    const { editor } = mountedEditor(view.container)
    await waitFor(() => {
      expect(view.container.querySelector('[data-bot-group-reply-banner]')).not.toBeNull()
    })
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('@', editor.state.doc.content.size - 1))
    })
    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeTruthy()
    })
    fireEvent.keyDown(textbox, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull()
    })
    expect(view.container.querySelector('[data-bot-group-reply-banner]')).not.toBeNull()
    expect(stopCalls).toHaveLength(1)

    // Next Escape cancels the reply banner without stopping working bots again.
    fireEvent.keyDown(textbox, { key: 'Escape' })
    await waitFor(() => {
      expect(view.container.querySelector('[data-bot-group-reply-banner]')).toBeNull()
    })
    expect(stopCalls).toHaveLength(1)
  })

  it('id=4891539515: Escape in active room A never cancels reply target in hidden retained room B', async () => {
    harnessState.rpc = async (method, params) => {
      if (method === 'bots.groups.read') {
        const groupId = String(params.groupId)
        return baseTranscript(groupId === ROOM_A ? roomA : roomB, sampleMessages(groupId))
      }
      throw new Error(`Unexpected RPC ${method}`)
    }

    function RetainedRooms({ active }: { active: 'a' | 'b' }): React.JSX.Element {
      return (
        <TooltipProvider>
          <NativeChatComposerEditorOwner>
            <div data-testid="pane-a">
              <BotGroupChat
                roomId={ROOM_A}
                tabId="tab-a"
                isVisible={active === 'a'}
                isFocusedGroup={active === 'a'}
              />
            </div>
            <div data-testid="pane-b">
              <BotGroupChat
                roomId={ROOM_B}
                tabId="tab-b"
                isVisible={active === 'b'}
                isFocusedGroup={active === 'b'}
              />
            </div>
          </NativeChatComposerEditorOwner>
        </TooltipProvider>
      )
    }

    const view = render(<RetainedRooms active="b" />)
    const paneB = screen.getByTestId('pane-b')
    await waitFor(() => {
      expect(paneB.querySelector(`[data-thread-node-id="turn:${ROOM_B}-op-1"]`)).not.toBeNull()
    })

    // Select a reply target in Room B.
    const roomBTurn = paneB.querySelector<HTMLElement>(
      `[data-thread-node-id="turn:${ROOM_B}-op-1"]`
    )!
    fireEvent.click(within(roomBTurn).getByRole('button', { name: /Reply to Release Bot/i }))
    expect(paneB.querySelector('[data-bot-group-reply-banner]')).not.toBeNull()

    // Switch active room to A (Room B stays mounted with isVisible={false}, as in RetainedPaneHost).
    view.rerender(<RetainedRooms active="a" />)
    const paneA = screen.getByTestId('pane-a')
    await waitFor(() => {
      expect(paneA.querySelector(`[data-thread-node-id="turn:${ROOM_A}-op-1"]`)).not.toBeNull()
    })

    // Press Escape on a transcript control in Room A.
    const roomAControl = within(
      paneA.querySelector<HTMLElement>(`[data-thread-node-id="turn:${ROOM_A}-op-1"]`)!
    ).getByRole('button', { name: /Reply to Release Bot/i })
    roomAControl.focus()
    fireEvent.keyDown(roomAControl, { key: 'Escape' })

    // Switch back to Room B: its reply target and banner MUST still be active.
    view.rerender(<RetainedRooms active="b" />)
    expect(paneB.querySelector('[data-bot-group-reply-banner]')).not.toBeNull()
    expect(
      paneB.querySelector('[data-bot-group-reply-banner]')?.getAttribute('data-reply-operation-id')
    ).toBe(`${ROOM_B}-op-1`)
  })

  it('id=4891539483: keeps a newly selected reply target B (or reselected A) when an earlier pending send A resolves', async () => {
    let resolveFirstSend: ((value: { message: BotGroupMessage }) => void) | null = null
    const sentPayloads: Record<string, unknown>[] = []
    harnessState.rpc = async (method, params) => {
      if (method === 'bots.groups.read') {
        return baseTranscript(roomA, sampleMessages(ROOM_A))
      }
      if (method === 'bots.groups.send') {
        sentPayloads.push(params)
        if (sentPayloads.length === 1) {
          return new Promise((resolve) => {
            resolveFirstSend = resolve
          })
        }
        return {
          message: {
            id: 'sent-2',
            sequence: 12,
            groupId: ROOM_A,
            createdAt: 1_700_000_002_000,
            text: String(params.text),
            author: { kind: 'owner' },
            turns: [],
            displayPlacement: readDisplayPlacement(params.displayPlacement)
          }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    }

    const view = render(
      <TooltipProvider>
        <NativeChatComposerEditorOwner>
          <BotGroupChat roomId={ROOM_A} tabId="tab-a" isVisible isFocusedGroup />
        </NativeChatComposerEditorOwner>
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(
        view.container.querySelector(`[data-thread-node-id="turn:${ROOM_A}-op-1"]`)
      ).not.toBeNull()
    })

    // Select turn A (Release Bot) and start sending.
    const turnA = view.container.querySelector<HTMLElement>(
      `[data-thread-node-id="turn:${ROOM_A}-op-1"]`
    )!
    const turnB = view.container.querySelector<HTMLElement>(
      `[data-thread-node-id="turn:${ROOM_A}-op-2"]`
    )!
    fireEvent.click(within(turnA).getByRole('button', { name: /Reply to Release Bot/i }))

    const { editor } = mountedEditor(view.container)
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText('check build', editor.state.doc.content.size - 1)
      )
    })
    fireEvent.click(screen.getByRole('button', { name: /^Send/i }))

    await waitFor(() => {
      expect(sentPayloads).toHaveLength(1)
    })

    // While send A is still pending, select turn B (Code Reviewer).
    fireEvent.click(within(turnB).getByRole('button', { name: /Reply to Code Reviewer/i }))
    expect(
      view.container
        .querySelector('[data-bot-group-reply-banner]')
        ?.getAttribute('data-reply-operation-id')
    ).toBe(`${ROOM_A}-op-2`)

    // Now send A succeeds! Turn B's banner MUST remain selected.
    await act(async () => {
      resolveFirstSend?.({
        message: {
          id: 'sent-1',
          sequence: 11,
          groupId: ROOM_A,
          createdAt: 1_700_000_001_000,
          text: String(sentPayloads[0]!.text),
          author: { kind: 'owner' },
          turns: [],
          displayPlacement: readDisplayPlacement(sentPayloads[0]!.displayPlacement)
        }
      })
    })

    expect(
      view.container
        .querySelector('[data-bot-group-reply-banner]')
        ?.getAttribute('data-reply-operation-id')
    ).toBe(`${ROOM_A}-op-2`)

    // Sending again carries turn B's placement.
    let resolveSecondSend: ((value: { message: BotGroupMessage }) => void) | null = null
    const origRpc = harnessState.rpc!
    harnessState.rpc = async (method, params) => {
      if (method === 'bots.groups.send') {
        sentPayloads.push(params)
        return new Promise((resolve) => {
          resolveSecondSend = resolve
        })
      }
      return origRpc(method, params)
    }
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText('check lock', editor.state.doc.content.size - 1)
      )
    })
    fireEvent.click(screen.getByRole('button', { name: /^Send/i }))
    await waitFor(() => {
      expect(sentPayloads).toHaveLength(2)
    })
    expect(sentPayloads[1]!.displayPlacement).toEqual({
      kind: 'attach',
      messageId: `${ROOM_A}-msg-1`,
      operationId: `${ROOM_A}-op-2`
    })

    // Reselecting the SAME turn B while send B is pending also survives send B's resolution.
    fireEvent.click(within(turnB).getByRole('button', { name: /Reply to Code Reviewer/i }))
    await act(async () => {
      resolveSecondSend?.({
        message: {
          id: 'sent-2',
          sequence: 12,
          groupId: ROOM_A,
          createdAt: 1_700_000_002_000,
          text: String(sentPayloads[1]!.text),
          author: { kind: 'owner' },
          turns: [],
          displayPlacement: readDisplayPlacement(sentPayloads[1]!.displayPlacement)
        }
      })
    })
    expect(
      view.container
        .querySelector('[data-bot-group-reply-banner]')
        ?.getAttribute('data-reply-operation-id')
    ).toBe(`${ROOM_A}-op-2`)
  })

  it('id=4891539491: expands collapsed parent branch and scrolls to newly sent reply after forest updates', async () => {
    const scrollIntoViewMock = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoViewMock

    harnessState.rpc = async (method, params) => {
      if (method === 'bots.groups.read') {
        return baseTranscript(roomA, sampleMessages(ROOM_A))
      }
      if (method === 'bots.groups.send') {
        return {
          message: {
            id: 'sent-under-collapsed',
            sequence: 11,
            groupId: ROOM_A,
            createdAt: 1_700_000_001_000,
            text: String(params.text),
            author: { kind: 'owner' },
            turns: [],
            displayPlacement: readDisplayPlacement(params.displayPlacement)
          }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    }

    const view = render(
      <TooltipProvider>
        <NativeChatComposerEditorOwner>
          <BotGroupChat roomId={ROOM_A} tabId="tab-a" isVisible isFocusedGroup />
        </NativeChatComposerEditorOwner>
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(
        view.container.querySelector(`[data-thread-node-id="turn:${ROOM_A}-op-2"]`)
      ).not.toBeNull()
    })

    // 1. Select Reply on turn 2.
    const turn2 = view.container.querySelector<HTMLElement>(
      `[data-thread-node-id="turn:${ROOM_A}-op-2"]`
    )!
    fireEvent.click(within(turn2).getByRole('button', { name: /Reply to Code Reviewer/i }))

    // 2. Collapse the parent root branch BEFORE sending.
    const rootArticle = view.container.querySelector<HTMLElement>(
      `[data-thread-node-id="${ROOM_A}-msg-1"]`
    )!
    fireEvent.click(within(rootArticle).getByRole('button', { name: /Collapse You thread/i }))
    expect(rootArticle.querySelector('[data-thread-collapsed-pill]')).not.toBeNull()

    // 3. Send the reply.
    const { editor } = mountedEditor(view.container)
    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText('please chunk backfill', editor.state.doc.content.size - 1)
      )
    })
    fireEvent.click(screen.getByRole('button', { name: /^Send/i }))

    // 4. Parent must expand once the sent message enters the forest, and scrollIntoView runs on it.
    await waitFor(() => {
      expect(rootArticle.querySelector('[data-thread-collapsed-pill]')).toBeNull()
      expect(
        view.container.querySelector('[data-thread-node-id="sent-under-collapsed"]')
      ).not.toBeNull()
      expect(scrollIntoViewMock).toHaveBeenCalled()
    })
  })

  it('id=4891539555: does not emit a fake new-reply pill when loading earlier history, while genuinely new replies to older topics still notify', async () => {
    const recentPage: BotGroupMessage[] = [
      {
        id: 'recent-topic',
        sequence: 20,
        groupId: ROOM_A,
        createdAt: 1_700_000_020_000,
        text: 'Recent topic',
        author: { kind: 'owner' },
        turns: []
      }
    ]
    const earlierPage: BotGroupMessage[] = [
      {
        id: 'older-history-topic',
        sequence: 5,
        groupId: ROOM_A,
        createdAt: 1_700_000_005_000,
        text: 'Older history topic',
        author: { kind: 'owner' },
        turns: [
          {
            operationId: 'op-history-1',
            botId: 'bot-release',
            botName: 'Release Bot',
            avatar: null,
            agent: 'claude',
            sessionId: 'sess-a-release',
            reply: 'Already settled historical answer.',
            outcome: 'success',
            durationMs: 1100
          },
          {
            operationId: 'op-history-pending',
            botId: 'bot-reviewer',
            botName: 'Code Reviewer',
            avatar: null,
            agent: 'codex',
            sessionId: 'sess-a-reviewer'
          }
        ]
      }
    ]
    let replyArrivedOnOlder = false

    harnessState.rpc = async (method, params) => {
      if (method === 'bots.groups.read') {
        if (params.beforeSequence === 20) {
          return baseTranscript(roomA, earlierPage, false)
        }
        if (replyArrivedOnOlder) {
          return baseTranscript(
            roomA,
            [
              ...recentPage,
              {
                id: 'new-followup-on-old',
                sequence: 21,
                groupId: ROOM_A,
                createdAt: 1_700_000_021_000,
                text: 'Followup',
                author: { kind: 'owner' },
                displayPlacement: { kind: 'attach', messageId: 'older-history-topic' },
                turns: [
                  {
                    operationId: 'op-genuine-new',
                    botId: 'bot-reviewer',
                    botName: 'Code Reviewer',
                    avatar: null,
                    agent: 'codex',
                    sessionId: 'sess-a-reviewer',
                    reply: 'Genuine brand-new reply on older topic!',
                    outcome: 'success',
                    durationMs: 900
                  }
                ]
              }
            ],
            true
          )
        }
        return baseTranscript(roomA, recentPage, true)
      }
      throw new Error(`Unexpected RPC ${method}`)
    }

    const view = render(
      <TooltipProvider>
        <NativeChatComposerEditorOwner>
          <BotGroupChat roomId={ROOM_A} tabId="tab-a" isVisible isFocusedGroup />
        </NativeChatComposerEditorOwner>
      </TooltipProvider>
    )

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Load earlier messages/i })).toBeTruthy()
    })

    const scroller = screen.getByTestId('room-scroller')
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this === scroller) {
        return new DOMRect(0, 0, 760, 260)
      }
      const nodeId = this.getAttribute('data-thread-node-id')
      const rootId = this.getAttribute('data-thread-root')
      if (
        nodeId === 'turn:op-history-1' ||
        nodeId === 'turn:op-genuine-new' ||
        rootId === 'older-history-topic'
      ) {
        return new DOMRect(0, -160, 760, 60)
      }
      return origGetRect.call(this)
    })

    // Load earlier historical messages (they appear above the viewport).
    fireEvent.click(screen.getByRole('button', { name: /Load earlier messages/i }))

    await waitFor(() => {
      expect(
        view.container.querySelector('[data-thread-node-id="turn:op-history-1"]')
      ).not.toBeNull()
    })

    // Loading history must NOT produce a fake new-reply jump pill!
    expect(view.container.querySelector('[data-bot-group-new-reply-pill]')).toBeNull()

    // Now a genuinely new reply arrives attached to that older topic (above the viewport).
    replyArrivedOnOlder = true
    act(() => {
      for (const listener of harnessState.botsChangedListeners) {
        listener('local', { kinds: ['groups'], groupIds: [ROOM_A] })
      }
    })

    await waitFor(() => {
      const pill = view.container.querySelector('[data-bot-group-new-reply-pill]')
      expect(pill).not.toBeNull()
      expect(pill?.textContent).toContain('Code Reviewer replied in "Older history topic"')
      expect(pill?.textContent).not.toContain('+1')
    })
  })
})
