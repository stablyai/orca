// @vitest-environment happy-dom
// Perf contract (#87347): a saved position waiting for the newest rows never searches the chat again as its tail grows.
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, useRef, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { useAppStore } from '@/store'
import {
  NativeChatViewTabContext,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatCatchUp } from '../history/native-chat-catch-up'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

const TAB = { tabId: 'tab', worktreeId: 'worktree' }
const TRANSCRIPT = 'transcript'
const NOOP = (): void => {}
const initialStore = useAppStore.getState()

/** Every full search reads the oldest row's id. */
function chat(oldest: number, size: number) {
  const searched = { count: 0 }
  const row = (sequence: number): AgentJournalRenderItem => ({
    itemId: `item-${sequence}`,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'row' }] }
  })
  const items = Array.from({ length: size }, (_, index) => row(oldest + index))
  Object.defineProperty(items[0]!, 'itemId', {
    get: () => {
      searched.count++
      return `item-${oldest}`
    }
  })
  return { items, searched, append: () => items.push(row(oldest + items.length)) }
}

type Shown = { journalItems: readonly AgentJournalRenderItem[]; catchUp: NativeChatCatchUp }

function returnToSavedPosition(
  items: readonly AgentJournalRenderItem[],
  subagent?: { opened: boolean }
) {
  const loadEarlier = vi.fn(async () => 'exhausted' as const)
  const initialProps: Shown = { journalItems: items, catchUp: 'waiting' }
  const view = renderHook(
    ({ journalItems, catchUp }: Shown) =>
      useNativeChatNavigation({
        request: useNativeChatNavigationRequest([], TRANSCRIPT, true),
        rail: { items: [], onActivate: NOOP, stopGlide: NOOP },
        slots: [],
        waitingSlots: [],
        conversation: [],
        subagentRows: new Map(),
        roster: undefined,
        journalItems,
        subagentId: subagent ? 'agent' : null,
        subagentOpened: subagent?.opened,
        transcriptKey: TRANSCRIPT,
        session: { sessionId: 'chat', readPhase: 'ready', readCurrent: catchUp === null },
        catchUp,
        isVisible: true,
        loadEarlier,
        holdHistory: NOOP,
        releaseHistory: NOOP,
        scrollRef: useRef<HTMLDivElement>(null),
        scrollMessageToTop: NOOP,
        readerLeavesEnd: NOOP,
        readerAtEnd: () => true,
        scrollToBottom: NOOP
      }),
    {
      initialProps,
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(NativeChatViewTabContext, { value: TAB }, children)
    }
  )
  return { ...view, loadEarlier }
}

describe('a saved position while its chat catches up', () => {
  beforeEach(() => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view memory reads only the open tab's id.
    useAppStore.setState({
      unifiedTabsByWorktree: { [TAB.worktreeId]: [{ id: TAB.tabId }] }
    } as unknown as Partial<typeof initialStore>)
    writeNativeChatViewMemory(TAB, `reading-position:${TRANSCRIPT}`, {
      messageId: 'item-1',
      offset: 3,
      sequence: 1
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialStore, true)
  })

  it.each([300, 3_000, 30_000])('never searches %i rows again for 20 appends', async (size) => {
    const { items, searched, append } = chat(100, size)
    const { rerender, loadEarlier } = returnToSavedPosition(items)
    await act(async () => {})
    expect(searched.count).toBeGreaterThan(0)
    searched.count = 0
    for (let index = 0; index < 20; index++) {
      append()
      await act(async () => rerender({ journalItems: [...items], catchUp: 'waiting' }))
    }
    expect(searched.count).toBe(0)
    expect(loadEarlier).not.toHaveBeenCalled()

    await act(async () => rerender({ journalItems: items, catchUp: null }))
    expect(loadEarlier).toHaveBeenCalledTimes(1)
  })

  it.each([
    { opened: true, reads: 1 },
    { opened: false, reads: 0 }
  ])('reads $reads pages at once for a subagent with opened=$opened', async ({ opened, reads }) => {
    const { loadEarlier } = returnToSavedPosition(chat(100, 300).items, { opened })
    await act(async () => {})
    expect(loadEarlier).toHaveBeenCalledTimes(reads)
  })
})
