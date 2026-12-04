// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import {
  useNativeChatFindMatches,
  type NativeChatFindMatches
} from './use-native-chat-find-matches'
import { NativeChatFindBar } from './NativeChatFindBar'
import { useNativeChatFind } from './use-native-chat-find'
import { createNativeChatLoadedFindIndex } from './native-chat-loaded-find-rows'
import { NATIVE_CHAT_FIND_READER_SCROLL } from './native-chat-find-query'
import { nativeChatReaderScrollInputHandlers } from '../scroll/native-chat-reader-scroll-input'

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({ unifiedTabsByWorktree: {}, keybindings: {} })) }
})

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1', conversation: 'claude:s1' }

function Transcript({
  restoredQuery,
  report,
  rows
}: {
  restoredQuery: string | null
  report: (find: NativeChatFindMatches) => void
  rows: readonly string[]
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLElement>(null)
  const find = useNativeChatFindMatches({
    rootRef,
    barRef,
    query: 'cat',
    isVisible: true,
    revealMatch: () => {},
    restoredQuery
  })
  useLayoutEffect(() => {
    report(find)
  })
  return (
    <div ref={rootRef}>
      <div data-native-chat-transcript-column="">
        {rows.map((row) => (
          <div key={row} data-native-chat-row-key={row}>
            cat cat
          </div>
        ))}
      </div>
    </div>
  )
}

function mount(
  restoredQuery: string | null,
  rows: readonly string[] = ['m1', 'm2']
): {
  find: () => NativeChatFindMatches
  draw: (rows: readonly string[]) => void
  unmount: () => void
} {
  let latest: NativeChatFindMatches | null = null
  const at = (drawn: readonly string[]) => (
    <NativeChatViewTabContext value={TAB}>
      <Transcript restoredQuery={restoredQuery} report={(find) => (latest = find)} rows={drawn} />
    </NativeChatViewTabContext>
  )
  const view = render(at(rows))
  return {
    find: () => {
      if (!latest) {
        throw new Error('not rendered')
      }
      return latest
    },
    draw: (drawn) => view.rerender(at(drawn)),
    unmount: view.unmount
  }
}

beforeEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: [{ id: TAB.tabId } as Tab]
    }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('keeps the real Find bar idle for blank input and matches literal spaces within a query', () => {
  const revealFindMatch = vi.fn()
  const queryWithTwoSpaces = 'alpha  beta'
  function Chat() {
    const root = useRef<HTMLDivElement>(null)
    const composer = useRef(null)
    const list = useRef({ revealFindMatch })
    const find = useNativeChatFind(true, root, composer, list)
    return (
      <div ref={root}>
        <button type="button" onClick={() => find.open?.()}>
          Open Find
        </button>
        <div data-native-chat-scroll="">
          <div data-native-chat-transcript-column="">
            <span>{queryWithTwoSpaces}</span>
            <span>alpha beta</span>
          </div>
        </div>
        {find.isOpen ? <NativeChatFindBar find={find} isVisible /> : null}
      </div>
    )
  }
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 900, 30, 12))
  const view = render(
    <NativeChatViewTabContext value={TAB}>
      <Chat />
    </NativeChatViewTabContext>
  )
  fireEvent.click(view.getByRole('button', { name: 'Open Find' }))
  const input = view.getByRole('textbox', { name: 'Find in chat' })
  const search = view.getByRole('search')
  fireEvent.change(input, { target: { value: '  ' } })
  expect(search.textContent).toContain('0/0')
  expect(revealFindMatch).not.toHaveBeenCalled()

  fireEvent.change(input, { target: { value: queryWithTwoSpaces } })
  expect(search.textContent).toContain('1/1')
  expect(revealFindMatch).toHaveBeenCalledTimes(1)
})

it.each(['a failed reveal', 'reader scroll'])(
  'does not land an off-window hit after %s',
  async (interruption) => {
    const index = createNativeChatLoadedFindIndex()
    const revealFindMatch = vi.fn()
    const revealFindRow = vi.fn((_id: string, _onFailed?: () => void) => {})
    const { scroll, ...reader } = fixtureReader()
    function Chat({ mounted }: { mounted: boolean }) {
      const root = useRef<HTMLDivElement>(null)
      const composer = useRef(null)
      const list = useRef({ revealFindMatch, revealFindRow, loadedFindIndex: index })
      const find = useNativeChatFind(true, root, composer, list)
      return (
        <div ref={root}>
          <button type="button" onClick={() => find.open?.()}>
            Open Find
          </button>
          <div data-native-chat-scroll="" {...reader}>
            <div data-native-chat-transcript-column="">
              <div data-native-chat-window="">
                {mounted ? (
                  <div data-index="0" data-native-chat-message-id="off-window">
                    Beacon
                  </div>
                ) : null}
              </div>
            </div>
          </div>
          {find.isOpen ? <NativeChatFindBar find={find} isVisible /> : null}
        </div>
      )
    }
    index.setSlots([
      {
        kind: 'message',
        message: {
          id: 'off-window',
          role: 'user',
          source: 'transcript',
          timestamp: null,
          blocks: [{ type: 'text', text: 'Beacon' }]
        },
        turnKey: undefined,
        activeTurnIsWorking: false,
        trailingRun: false,
        receipt: undefined,
        status: undefined,
        folded: false,
        drawsMessage: true,
        turnFolds: false,
        turnDiff: undefined,
        estimatedHeight: 40
      }
    ])
    const tree = (mounted: boolean) => (
      <NativeChatViewTabContext value={TAB}>
        <Chat mounted={mounted} />
      </NativeChatViewTabContext>
    )
    const view = render(tree(false))
    try {
      fireEvent.click(view.getByRole('button', { name: 'Open Find' }))
      fireEvent.change(view.getByRole('textbox', { name: 'Find in chat' }), {
        target: { value: 'beacon' }
      })
      await waitFor(() => expect(revealFindRow.mock.calls[0]?.[0]).toBe('off-window'))
      if (interruption === 'a failed reveal') {
        act(() => revealFindRow.mock.calls[0]?.[1]?.())
      } else {
        scroll(view.getByRole('region'))
      }
      view.rerender(tree(true))
      await act(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
      })
      expect(revealFindMatch).not.toHaveBeenCalled()
    } finally {
      view.unmount()
      index.setSlots(undefined)
    }
  }
)

function fixtureReader() {
  let scroller: HTMLElement | undefined
  const handlers = nativeChatReaderScrollInputHandlers({
    onReaderScroll: () =>
      scroller?.dispatchEvent(new Event(NATIVE_CHAT_FIND_READER_SCROLL, { bubbles: true })),
    onLeaveEnd: () => {},
    onScrollGesture: () => {}
  })
  return {
    ...handlers,
    scroll(node: HTMLElement) {
      scroller = node
      fireEvent.wheel(node, { deltaY: 30 })
    }
  }
}

it('a chat switched back to keeps the match Find had selected', () => {
  const first = mount(null)
  expect(first.find().matchCount).toBe(4)
  act(() => first.find().step(1))
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(2)
  first.unmount()
  const back = mount('cat')
  expect(back.find().activeIndex).toBe(2)
})

it("a chat whose kept match's row draws after the first search still lands on that match", async () => {
  const first = mount(null)
  act(() => first.find().step(1))
  expect(first.find().activeIndex).toBe(1)
  first.unmount()
  // Back with only the newest row drawn, as a remount starts at the end.
  const back = mount('cat', ['m2'])
  expect(back.find().activeIndex).toBe(0)
  await act(async () => {
    back.draw(['m1', 'm2'])
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  expect(back.find().activeIndex).toBe(1)
})
