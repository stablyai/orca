// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'
import { useNativeChatHistoryJump } from './use-native-chat-history-jump'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'

const A: NativeChatViewTab = { tabId: 'tab-a', worktreeId: 'wt' }
const B: NativeChatViewTab = { tabId: 'tab-b', worktreeId: 'wt' }
const KEY = 'reading-position:t'

/** A host whose target sits `depth` pages back; each page resolves when the test says. */
function host(depth: number, omitted = false) {
  let loaded = 0
  const pending: ((result: NativeChatOlderPageResult) => void)[] = []
  return {
    reads: 0,
    holds: 0,
    step: () =>
      omitted ? ('stop' as const) : loaded >= depth ? ('landed' as const) : ('page' as const),
    load(): Promise<NativeChatOlderPageResult> {
      this.reads += 1
      return new Promise((resolve) =>
        pending.push((result) => {
          if (result === 'applied') {
            loaded += 1
          }
          resolve(result)
        })
      )
    },
    resolve: (result: NativeChatOlderPageResult) => pending.shift()?.(result)
  }
}

type Host = ReturnType<typeof host>
type Props = { tab: NativeChatViewTab; isVisible: boolean; host: Host; rows?: HTMLElement }

function useRestore({ tab, isVisible, host: chat, rows }: Props) {
  const identity = `${tab.tabId}:t`
  const jump = useNativeChatHistoryJump({
    step: () => chat.step(),
    loadEarlier: () => chat.load(),
    beforeBudgetedPage: () => (chat.holds += 1),
    identity,
    sessionKey: 'session',
    isVisible
  })
  return useNativeChatReadingPosition({
    positionKey: 't',
    isVisible,
    ready: true,
    scrollRef: { current: rows ?? null },
    readerAtEnd: () => rows === undefined,
    messageIdAt: () => 'newer',
    waitingMessageIdAt: () => null,
    jumpTo: (position, settled, budget) =>
      jump.start(
        { kind: 'item', id: position.messageId, offset: position.offset, budget },
        settled
      ),
    onGiveUp: () => {}
  })
}

// The slot's tab, read on every render so a rerender can swap it as a reused chat slot does.
let shownTab = A
const inShownTab = ({ children }: { children: ReactNode }) => (
  <NativeChatViewTabContext value={shownTab}>{children}</NativeChatViewTabContext>
)

function render(props: Props) {
  shownTab = props.tab
  const view = renderHook(useRestore, { initialProps: props, wrapper: inShownTab })
  return {
    ...view,
    rerender: (next: Props) => {
      shownTab = next.tab
      view.rerender(next)
    }
  }
}

function bookmark(tab: NativeChatViewTab, pages = 0, epoch = 1) {
  writeNativeChatViewMemory(tab, KEY, {
    messageId: 'deep',
    offset: 12,
    epoch,
    pages,
    deferred: false
  })
}

const entry = (tab: NativeChatViewTab) =>
  readNativeChatViewMemory<{ pages: number; deferred: boolean; epoch: number }>(tab, KEY)

async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      wt: [{ id: A.tabId } as Tab, { id: B.tabId } as Tab]
    }
  })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([A.tabId, B.tabId])
})

it('a bookmark three pages back, hidden mid-page, keeps its charges and lands on the next reveal', async () => {
  const chat = host(3)
  bookmark(A)
  const view = render({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('applied')
  await settle()
  // Page 2 is in flight when the view hides; it still lands its rows and stays charged.
  view.rerender({ tab: A, isVisible: false, host: chat })
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toMatchObject({ pages: 2, deferred: true })
  view.rerender({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('applied')
  await settle()
  expect(chat.reads).toBe(3)
  expect(entry(A)).toBeUndefined()
})

it('a spent bookmark that is not loaded reads and holds nothing, and stays', async () => {
  const chat = host(5)
  bookmark(A, 3)
  render({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(chat.reads).toBe(0)
  expect(chat.holds).toBe(0)
  expect(entry(A)).toMatchObject({ pages: 3, deferred: true })
})

it('a spent bookmark already loaded lands with no reads and is cleared', async () => {
  const chat = host(0)
  bookmark(A, 3)
  render({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(chat.reads).toBe(0)
  expect(entry(A)).toBeUndefined()
})

it('a bookmark landed after a charge is cleared; one replaced mid-restore is left alone', async () => {
  const chat = host(1)
  bookmark(A)
  render({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toBeUndefined()

  const again = host(1)
  bookmark(A, 0, 7)
  render({ tab: A, isVisible: true, host: again })
  await settle()
  // The reader left a newer place while the page was in flight.
  bookmark(A, 0, 8)
  again.resolve('applied')
  await settle()
  expect(entry(A)).toMatchObject({ epoch: 8, pages: 0 })
})

it('a restore settling after its tab closed recreates nothing', async () => {
  const chat = host(3)
  bookmark(A)
  render({ tab: A, isVisible: true, host: chat })
  await settle()
  releaseNativeChatViewTabs([A.tabId])
  chat.resolve('failed')
  await settle()
  expect(entry(A)).toBeUndefined()
})

it("a slot swapped mid-page leaves the next chat's bookmark alone and keeps the old one's charge", async () => {
  const chatA = host(3)
  const chatB = host(0)
  bookmark(A)
  bookmark(B, 0, 2)
  const view = render({ tab: A, isVisible: true, host: chatA })
  await settle()
  view.rerender({ tab: B, isVisible: true, host: chatB })
  chatA.resolve('applied')
  await settle()
  expect(entry(A)).toMatchObject({ pages: 1, deferred: true })
  // B's own bookmark was loaded, so it landed and cleared without a read.
  expect(chatB.reads).toBe(0)
  expect(entry(B)).toBeUndefined()
})

it('only a reader gesture lets a leave replace an unreached bookmark', async () => {
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
    frame(0)
    return 0
  })
  const rows = document.createElement('div')
  rows.innerHTML = '<div data-native-chat-window><div data-index="0"></div></div>'
  const chat = host(5)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: chat, rows })
  await settle()
  // A programmatic scroll then a hide keeps the bookmark.
  rows.dispatchEvent(new Event('scroll'))
  view.rerender({ tab: A, isVisible: false, host: chat, rows })
  expect(entry(A)).toMatchObject({ epoch: 1, deferred: true })
  view.rerender({ tab: A, isVisible: true, host: chat, rows })
  await settle()
  act(() => view.result.current.noteReaderGesture())
  view.rerender({ tab: A, isVisible: false, host: chat, rows })
  expect(entry(A)).toMatchObject({ pages: 0, deferred: false })
  expect(entry(A)?.epoch).not.toBe(1)
  vi.unstubAllGlobals()
})

it('a failed page is refunded, so the next reveal reads the same pages again and lands', async () => {
  const chat = host(2)
  bookmark(A)
  const view = render({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('failed')
  await settle()
  expect(entry(A)).toMatchObject({ pages: 0, deferred: true })
  view.rerender({ tab: A, isVisible: false, host: chat })
  view.rerender({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('applied')
  await settle()
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toBeUndefined()
})

it('a bookmark whose row is loaded but drawn by nothing is cleared, as before', async () => {
  bookmark(A, 3)
  render({ tab: A, isVisible: true, host: host(0, true) })
  await settle()
  expect(entry(A)).toBeUndefined()
})
