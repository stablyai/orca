// @vitest-environment happy-dom
import { createContext, useContext, useLayoutEffect, useRef, type ComponentType } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatSurfaceSlot } from '../../pane/routing/NativeChatSurfaceHost'
import type { ShownNativeChatSurfaceEntry } from '../../pane/routing/native-chat-surface-slots'
import {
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
  useAppStore: Object.assign(
    (selector: (state: { focusGroup: () => void }) => unknown) =>
      selector({ focusGroup: () => {} }),
    {
      getState: () => ({ unifiedTabsByWorktree: { fixture: [{ id: 'tab-a' }, { id: 'tab-b' }] } })
    }
  )
}))

type FixtureTranscriptProps = { chat: Chat; visible: boolean }
const FixtureTranscript = createContext<ComponentType<FixtureTranscriptProps> | null>(null)
vi.mock('../../NativeChatView', () => ({
  default: function TestView({ sessionId, isVisible }: { sessionId: string; isVisible: boolean }) {
    const Transcript = useContext(FixtureTranscript)
    return Transcript ? (
      <Transcript chat={sessionId === 'chat-a' ? 'a' : 'b'} visible={isVisible} />
    ) : null
  }
}))

const tabs = {
  a: { tabId: 'tab-a', worktreeId: 'fixture', conversation: 'chat-a' },
  b: { tabId: 'tab-b', worktreeId: 'fixture', conversation: 'chat-b' }
}
const bookmarks = {
  a: { messageId: 'older-a', offset: 17, epoch: 1, pages: 0, deferred: false },
  b: { messageId: 'older-b', offset: 31, epoch: 1, pages: 0, deferred: false }
}
type Chat = keyof typeof tabs
const memoryKey = (chat: Chat) => `reading-position:${tabs[chat].conversation}`
const bookmark = (chat: Chat) => readNativeChatViewMemory(tabs[chat], memoryKey(chat))
const place = ({ messageId, offset }: (typeof bookmarks)[Chat]) => ({ messageId, offset })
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

type View = { chat: Chat; visible?: boolean; present?: boolean }
function surfaceEntry(chat: Chat, visible: boolean): ShownNativeChatSurfaceEntry {
  const { tabId, worktreeId, conversation } = tabs[chat]
  return {
    tab: {
      id: tabId,
      worktreeId,
      entityId: conversation,
      groupId: 'fixture-group',
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      label: conversation,
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    worktreeId,
    groupId: 'fixture-group',
    owner: 'local',
    isActive: visible,
    isFocusedGroup: visible,
    preparingHandoff: false,
    hasSplitGroups: false,
    handoffId: null
  }
}

let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(() => {
  root?.unmount()
  host?.remove()
  root = undefined
  host = undefined
  vi.restoreAllMocks()
  releaseNativeChatViewTabs([tabs.a.tabId, tabs.b.tabId])
})

async function mountRestore() {
  for (const chat of ['a', 'b'] as const) {
    writeNativeChatViewMemory(tabs[chat], memoryKey(chat), bookmarks[chat])
  }
  const loads: Record<Chat, (() => void)[]> = { a: [], b: [] }
  const applied = new Set<Chat>()
  const commits: string[] = []
  const disconnected = vi.fn()
  const land = vi.fn((_row: HTMLElement, _edge?: string, _inset?: number) => {})
  const scrollToBottom = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  const mounted = createRoot(host)
  root = mounted

  function Transcript({ chat, visible }: FixtureTranscriptProps) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const transcript = tabs[chat].conversation
    const loaded = applied.has(chat)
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
        loads[chat].push(() => {
          applied.add(chat)
          page.resolve('applied')
        })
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
    useLayoutEffect(() => {
      commits.push(`${chat}:${loaded ? 'older' : 'latest'}`)
    })
    useLayoutEffect(() => () => disconnected(), [])
    return (
      <div ref={scrollRef} data-reader="">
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
  const show = ({ chat, visible = true, present = true }: View) => {
    flushSync(() => {
      mounted.render(
        // oxlint-disable-next-line react/jsx-no-constructed-context-values -- Stable across this fixture's renders.
        <FixtureTranscript value={Transcript}>
          {present ? <NativeChatSurfaceSlot entry={surfaceEntry(chat, visible)} /> : null}
        </FixtureTranscript>
      )
    })
  }
  const reader = () => host?.querySelector<HTMLDivElement>('[data-reader]')
  show({ chat: 'a' })
  await vi.waitFor(() => expect(loads.a).toHaveLength(1))
  const interruptAppliedPage = async (view: View) => {
    const before = commits.length
    const entered = Promise.withResolvers<AbortSignal>()
    const addListener = AbortSignal.prototype.addEventListener
    const registration = vi
      .spyOn(AbortSignal.prototype, 'addEventListener')
      .mockImplementation(function (this: AbortSignal, ...args) {
        addListener.apply(this, args)
        if (args[0] === 'abort') {
          entered.resolve(this)
        }
      })
    loads.a[0]!()
    // The applied response's continuation registers the real waiter in this microtask.
    await Promise.resolve()
    expect(applied.has('a')).toBe(true)
    expect(registration).toHaveBeenCalledOnce()
    const signal = await entered.promise
    registration.mockRestore()
    expect(signal.aborted).toBe(false)
    expect(commits).toHaveLength(before)
    expect(reader()?.textContent).toBe('latest-a')
    // Win over the pending commit without waiting for another task.
    show(view)
    expect(signal.aborted).toBe(true)
    expect(commits.slice(before)).not.toContain('a:older')
  }
  const expectRestored = async (chat: Chat) => {
    await vi.waitFor(() => expect(bookmark(chat)).toBeUndefined())
    const [row, edge, offset] = land.mock.calls.at(-1) ?? []
    expect([row?.textContent, edge, offset]).toEqual([
      bookmarks[chat].messageId,
      'start',
      bookmarks[chat].offset
    ])
  }
  return {
    loads,
    land,
    scrollToBottom,
    show,
    reader,
    disconnected,
    interruptAppliedPage,
    expectRestored
  }
}

it('keeps independent bookmarks when a warm slot switches with an applied page waiting to commit', async () => {
  const chat = await mountRestore()
  const reader = chat.reader()
  await chat.interruptAppliedPage({ chat: 'b' })
  expect(chat.reader()).toBe(reader)
  await vi.waitFor(() => expect(chat.loads.b).toHaveLength(1))
  expect(bookmark('a')).toMatchObject(place(bookmarks.a))
  expect(bookmark('b')).toMatchObject(place(bookmarks.b))
  expect(chat.land).not.toHaveBeenCalled()
  chat.loads.b[0]!()
  await chat.expectRestored('b')
  chat.show({ chat: 'a' })
  await chat.expectRestored('a')
  expect(chat.loads.a).toHaveLength(1)
  expect(chat.land).toHaveBeenCalledTimes(2)
  expect(chat.scrollToBottom).not.toHaveBeenCalled()
})

it.each(['Activity hide', 'unmount'])(
  'retains the tab bookmark when %s interrupts an applied page waiting to commit',
  async (action) => {
    const chat = await mountRestore()
    const reader = chat.reader()
    const hidden = action === 'Activity hide'
    await chat.interruptAppliedPage({ chat: 'a', visible: false, present: hidden })
    expect(chat.reader()).toBe(hidden ? reader : null)
    expect(chat.disconnected).toHaveBeenCalledOnce()
    if (hidden) {
      expect(reader?.style.display).toBe('none')
    }
    expect(bookmark('a')).toMatchObject(place(bookmarks.a))
    expect(bookmark('b')).toMatchObject(place(bookmarks.b))
    expect(chat.land).not.toHaveBeenCalled()
    chat.show({ chat: 'a' })
    await chat.expectRestored('a')
    expect(chat.loads.a).toHaveLength(1)
    expect(chat.land).toHaveBeenCalledOnce()
    expect(chat.scrollToBottom).not.toHaveBeenCalled()
  }
)
