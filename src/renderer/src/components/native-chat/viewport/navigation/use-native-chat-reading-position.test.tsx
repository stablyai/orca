// @vitest-environment happy-dom
import { startTransition, useLayoutEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ unifiedTabsByWorktree: { fixture: [{ id: 'tab-a' }, { id: 'tab-b' }] } })
  }
}))

const tabs = {
  a: { tabId: 'tab-a', worktreeId: 'fixture', conversation: 'chat-a' },
  b: { tabId: 'tab-b', worktreeId: 'fixture', conversation: 'chat-b' }
}
const bookmarks = {
  a: { messageId: 'older-a', offset: 17 },
  b: { messageId: 'older-b', offset: 31 }
}
type Chat = keyof typeof tabs
const memoryKey = (chat: Chat) => `reading-position:${tabs[chat].conversation}`
const bookmark = (chat: Chat) => readNativeChatViewMemory(tabs[chat], memoryKey(chat))
const noop = () => {}

function slot(id: string): NativeChatMessageSlot {
  const message: NativeChatMessage = {
    id,
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: []
  }
  return {
    kind: 'message',
    message,
    turnKey: undefined,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: false,
    drawsMessage: true,
    turnFolds: false,
    turnDiff: undefined,
    estimatedHeight: 24
  }
}

type View = { chat: Chat; visible?: boolean; present?: boolean; loaded?: boolean }
let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(() => {
  root?.unmount()
  host?.remove()
  root = undefined
  host = undefined
  releaseNativeChatViewTabs([tabs.a.tabId, tabs.b.tabId])
})

async function mountRestore() {
  for (const chat of ['a', 'b'] as const) {
    writeNativeChatViewMemory(tabs[chat], memoryKey(chat), bookmarks[chat])
  }
  const loads = { a: [] as (() => void)[], b: [] as (() => void)[] }
  const land = vi.fn((_row: HTMLElement, _edge?: string, _inset?: number) => {})
  const scrollToBottom = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  const mounted = createRoot(host)
  root = mounted

  function Transcript({ chat, visible = true, loaded = false }: View) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const transcript = tabs[chat].conversation
    const slots = loaded
      ? [slot(bookmarks[chat].messageId), slot(`latest-${chat}`)]
      : [slot(`latest-${chat}`)]
    const request = useNativeChatNavigationRequest(slots, transcript, visible)
    useNativeChatNavigation({
      request,
      rail: { items: [], onActivate: noop },
      slots,
      waitingSlots: [],
      conversation: slots.map((entry) => entry.message),
      subagentRows: new Map(),
      roster: undefined,
      journalItems: undefined,
      subagentId: null,
      transcriptKey: transcript,
      session: { sessionId: transcript, readPhase: 'ready' },
      isVisible: visible,
      loadEarlier: () => {
        const page = Promise.withResolvers<NativeChatOlderPageResult>()
        loads[chat].push(() => page.resolve('applied'))
        return page.promise
      },
      holdHistory: noop,
      releaseHistory: noop,
      scrollRef,
      scrollMessageToTop: land,
      readerLeavesEnd: noop,
      readerAtEnd: () => true,
      scrollToBottom
    })
    return (
      <div ref={scrollRef} hidden={!visible} data-reader="">
        <div data-native-chat-window="">
          {slots.map((entry, index) => (
            <div key={entry.message.id} data-index={index}>
              {entry.message.id}
            </div>
          ))}
        </div>
      </div>
    )
  }
  function Surface({ view, onCommit }: { view: View; onCommit: () => void }) {
    useLayoutEffect(onCommit, [onCommit])
    return (
      <NativeChatViewTabContext value={tabs[view.chat]}>
        {view.present === false ? null : <Transcript {...view} />}
      </NativeChatViewTabContext>
    )
  }
  const show = (view: View, duringLayout = noop) =>
    new Promise<void>((resolve) => {
      // A concurrent slot change can leave passive cleanup until after the layout commit.
      startTransition(() =>
        mounted.render(
          <Surface
            view={view}
            onCommit={() => {
              duringLayout()
              resolve()
            }}
          />
        )
      )
    })
  const reader = () => host?.querySelector('[data-reader]')
  await show({ chat: 'a' })
  await vi.waitFor(() => expect(loads.a).toHaveLength(1))
  const finish = async (chat: Chat, attempt: number) => {
    await show({ chat, loaded: true }, loads[chat][attempt])
    await vi.waitFor(() => expect(bookmark(chat)).toBeUndefined())
    const [row, edge, offset] = land.mock.calls.at(-1) ?? []
    expect([row?.textContent, edge, offset]).toEqual([
      bookmarks[chat].messageId,
      'start',
      bookmarks[chat].offset
    ])
  }
  return { loads, land, scrollToBottom, show, reader, finish }
}

it('keeps independent bookmarks while a warm slot switches during a history read', async () => {
  const chat = await mountRestore()
  const reader = chat.reader()
  await chat.show({ chat: 'b' }, chat.loads.a[0])
  expect(chat.reader()).toBe(reader)
  await vi.waitFor(() => expect(chat.loads.b).toHaveLength(1))
  expect(bookmark('a')).toBe(bookmarks.a)
  expect(bookmark('b')).toBe(bookmarks.b)
  expect(chat.land).not.toHaveBeenCalled()
  await chat.finish('b', 0)
  await chat.show({ chat: 'a' })
  await vi.waitFor(() => expect(chat.loads.a).toHaveLength(2))
  await chat.finish('a', 1)
  expect(chat.land).toHaveBeenCalledTimes(2)
  expect(chat.scrollToBottom).not.toHaveBeenCalled()
})

it.each(['hide', 'unmount'])(
  'retains the tab bookmark when a page settles after %s',
  async (action) => {
    const chat = await mountRestore()
    const reader = chat.reader()
    await chat.show({ chat: 'a', visible: false, present: action === 'hide' }, chat.loads.a[0])
    expect(chat.reader()).toBe(action === 'hide' ? reader : null)
    await chat.show({ chat: 'a' })
    await vi.waitFor(() => expect(chat.loads.a).toHaveLength(2))
    expect(bookmark('a')).toBe(bookmarks.a)
    expect(bookmark('b')).toBe(bookmarks.b)
    expect(chat.land).not.toHaveBeenCalled()
    await chat.finish('a', 1)
    expect(chat.land).toHaveBeenCalledOnce()
    expect(chat.scrollToBottom).not.toHaveBeenCalled()
  }
)
