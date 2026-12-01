// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMemo, type ReactNode } from 'react'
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
import { nativeChatRestoreIdentity } from './native-chat-reading-position-entry'
import { useNativeChatHistoryJump } from './use-native-chat-history-jump'
import { useNativeChatReadingPosition } from './use-native-chat-reading-position'

const A: NativeChatViewTab = { tabId: 'tab-a', worktreeId: 'wt' }
const B: NativeChatViewTab = { tabId: 'tab-b', worktreeId: 'wt' }

/** A host whose target sits `depth` pages back; each page resolves when the test says. */
function host(depth: number, omitted = false) {
  let loaded = 0
  const pending: ((result: NativeChatOlderPageResult) => void)[] = []
  return {
    reads: 0,
    holds: 0,
    steps: 0,
    step(): 'stop' | 'landed' | 'page' {
      this.steps += 1
      return omitted ? 'stop' : loaded >= depth ? 'landed' : 'page'
    },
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
type Props = {
  tab: NativeChatViewTab
  isVisible: boolean
  host: Host
  positionKey?: string
  rows?: HTMLDivElement
  atEnd?: boolean
  /** The message the reader's top row shows. */
  at?: string
}

function useRestore({ tab, isVisible, host: chat, positionKey = 't', rows, atEnd, at }: Props) {
  const scrollRef = useMemo(() => ({ current: rows ?? null }), [rows])
  const jump = useNativeChatHistoryJump({
    step: () => chat.step(),
    loadEarlier: () => chat.load(),
    beforeBudgetedPage: () => (chat.holds += 1),
    identity: nativeChatRestoreIdentity(tab.tabId, positionKey),
    sessionKey: 'session',
    isVisible
  })
  const position = useNativeChatReadingPosition({
    positionKey,
    isVisible,
    ready: true,
    scrollRef,
    readerAtEnd: () => atEnd ?? rows === undefined,
    messageIdAt: () => at ?? 'newer',
    waitingMessageIdAt: () => null,
    jumpTo: (at, settled, budget, identity) =>
      jump.start({ kind: 'item', id: at.messageId, offset: at.offset, budget, identity }, settled),
    landLoaded: () => {
      const step = chat.step()
      return step === 'landed' ? 'landed' : step === 'stop' ? 'undrawn' : 'unloaded'
    },
    onGiveUp: () => {}
  })
  // The reader's own scroll, as the transcript reports it: navigation stops and the gesture is noted.
  const scrollByReader = (): void => {
    jump.abort()
    position.takeOver(false)
  }
  return { ...position, scrollByReader }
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

function bookmark(tab: NativeChatViewTab, pages = 0, epoch = 1, key = 't') {
  writeNativeChatViewMemory(tab, `reading-position:${key}`, {
    messageId: 'deep',
    offset: 12,
    epoch,
    pages,
    deferred: false
  })
}

const entry = (tab: NativeChatViewTab, key = 't') =>
  readNativeChatViewMemory<{ messageId: string; pages: number; deferred: boolean; epoch: number }>(
    tab,
    `reading-position:${key}`
  )

function rowsAway(): HTMLDivElement {
  const rows = document.createElement('div')
  rows.innerHTML = '<div data-native-chat-window><div data-index="0"></div></div>'
  return rows
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
    frame(0)
    return 0
  })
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
  vi.unstubAllGlobals()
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

it('a spent bookmark lands on a loaded row, clears an undrawn one, and otherwise reads and holds nothing', async () => {
  const unloaded = host(5)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: unloaded })
  await settle()
  expect(unloaded.reads).toBe(0)
  expect(unloaded.holds).toBe(0)
  expect(entry(A)).toMatchObject({ pages: 3, deferred: true })
  view.unmount()

  render({ tab: A, isVisible: true, host: host(0) })
  await settle()
  expect(entry(A)).toBeUndefined()

  bookmark(A, 3)
  render({ tab: A, isVisible: true, host: host(0, true) })
  await settle()
  expect(entry(A)).toBeUndefined()
})

it('a bookmark landed after a charge is cleared; one replaced mid-restore is left alone', async () => {
  const chat = host(1)
  bookmark(A)
  const first = render({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toBeUndefined()
  first.unmount()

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

it("a slot swapped mid-page leaves the next chat's bookmark alone; the old one keeps its charge or refund", async () => {
  for (const late of ['applied', 'failed'] as const) {
    const chatA = host(3)
    const chatB = host(0)
    bookmark(A)
    bookmark(B, 0, 2)
    const view = render({ tab: A, isVisible: true, host: chatA })
    await settle()
    view.rerender({ tab: B, isVisible: true, host: chatB })
    chatA.resolve(late)
    await settle()
    expect(entry(A)).toMatchObject({ pages: late === 'applied' ? 1 : 0, deferred: true })
    // B's own bookmark was loaded, so it landed and cleared without a read.
    expect(chatB.reads).toBe(0)
    expect(entry(B)).toBeUndefined()
    view.unmount()
  }
})

it('a transcript switched in place restores its own bookmark, ordinary or spent', async () => {
  const view = render({ tab: A, isVisible: true, host: host(9) })
  await settle()
  bookmark(A, 0, 3, 'u')
  view.rerender({ tab: A, isVisible: true, host: host(0), positionKey: 'u' })
  await settle()
  expect(entry(A, 'u')).toBeUndefined()

  const spent = host(5)
  bookmark(A, 3, 4, 'v')
  view.rerender({ tab: A, isVisible: true, host: spent, positionKey: 'v' })
  await settle()
  expect(spent.reads).toBe(0)
  expect(spent.holds).toBe(0)
  expect(entry(A, 'v')).toMatchObject({ pages: 3, deferred: true })
})

it('a retry frame queued before a transcript switch never reads for the old one', async () => {
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
    frames.set(++nextFrame, frame)
    return nextFrame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const chat = host(3)
  bookmark(A)
  const view = render({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('superseded')
  await settle()
  const queued = [...frames.values()]
  expect(queued).toHaveLength(1)
  const incoming = host(9)
  view.rerender({ tab: A, isVisible: true, host: incoming, positionKey: 'u' })
  // Layout cleanup cancelled the frame; one forced to fire anyway finds another transcript shown.
  expect(frames.size).toBe(0)
  act(() => queued[0](0))
  await settle()
  expect(chat.reads).toBe(1)
  expect(incoming.steps).toBe(0)
  expect(incoming.reads).toBe(0)
  expect(incoming.holds).toBe(0)
  expect(entry(A)).toMatchObject({ pages: 0, deferred: true })
})

it('a reader who scrolls during a restore and leaves at once replaces the bookmark; the late page clears nothing', async () => {
  const rows = rowsAway()
  const chat = host(3)
  bookmark(A)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  act(() => view.result.current.scrollByReader())
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  const replaced = entry(A)
  expect(replaced).toMatchObject({ messageId: 'newer', pages: 0, deferred: false })
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toBe(replaced)
})

it('only a reader gesture lets a leave replace an unreached bookmark, and a gesture is used once', async () => {
  const rows = rowsAway()
  const chat = host(5)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  // A position cached, then a gesture with no new frame: the hide keeps the bookmark, and the gesture is spent.
  rows.dispatchEvent(new Event('scroll'))
  act(() => view.result.current.takeOver(false))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  expect(entry(A)).toMatchObject({ epoch: 1, deferred: true })
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  // A programmatic scroll away from the end then a hide keeps the bookmark.
  rows.dispatchEvent(new Event('scroll'))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  expect(entry(A)).toMatchObject({ epoch: 1, deferred: true })
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  // The reader's own scroll: the gesture, then the scroll it makes.
  act(() => view.result.current.takeOver(false))
  rows.dispatchEvent(new Event('scroll'))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  expect(entry(A)).toMatchObject({ messageId: 'newer', pages: 0, deferred: false })
  expect(entry(A)?.epoch).toBeGreaterThan(1)
})

it('after a landing, leaving keeps the landed place without another gesture', async () => {
  const rows = rowsAway()
  const chat = host(1)
  bookmark(A, 0, 5)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toBeUndefined()
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  // The landed place, captured as the landing put it: no row read from whatever is laid out now.
  expect(entry(A)).toMatchObject({ messageId: 'deep', offset: 12, pages: 0, deferred: false })
})

it('a view that outlived its tab writes nothing into the tab id opened again', async () => {
  const rows = rowsAway()
  const view = render({ tab: A, isVisible: true, host: host(9), rows, atEnd: false })
  await settle()
  releaseNativeChatViewTabs([A.tabId])
  // The id opens again and starts its own state.
  writeNativeChatViewMemory(A, 'other', 1)
  act(() => view.result.current.takeOver(false))
  view.rerender({ tab: A, isVisible: false, host: host(9), rows, atEnd: false })
  expect(entry(A)).toBeUndefined()
})

it('a position cached before the reader scrolled again cannot replace an unreached bookmark', async () => {
  const rows = rowsAway()
  const chat = host(5)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'older' })
  await settle()
  rows.dispatchEvent(new Event('scroll'))
  // The reader scrolls and leaves before a frame captures where they went.
  act(() => view.result.current.takeOver(false))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false, at: 'older' })
  expect(entry(A)).toMatchObject({ messageId: 'deep', epoch: 1, deferred: true })
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'later' })
  await settle()
  act(() => view.result.current.takeOver(false))
  rows.dispatchEvent(new Event('scroll'))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false, at: 'later' })
  expect(entry(A)).toMatchObject({ messageId: 'later', deferred: false })
})

it("a reveal clears only the bookmark this view's own leave wrote", async () => {
  const rows = rowsAway()
  const chat = host(9)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  const own = entry(A)
  expect(own).toMatchObject({ messageId: 'newer' })
  // Another writer keeps a newer bookmark in the same tab lifetime.
  bookmark(A, 0, (own?.epoch ?? 0) + 10)
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  expect(entry(A)).toMatchObject({ messageId: 'deep', epoch: (own?.epoch ?? 0) + 10 })
  // This view's next leave replaces it, and its own bookmark goes on the following reveal.
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false })
  expect(entry(A)).toMatchObject({ messageId: 'newer' })
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
  await settle()
  expect(entry(A)).toBeUndefined()
})

it('a charge refunded after a spent-looking reveal lets a later reveal read the page it gave back', async () => {
  const chat = host(5)
  bookmark(A, 2)
  const view = render({ tab: A, isVisible: true, host: chat })
  await settle()
  // The third page is in flight when the view hides and comes back.
  view.rerender({ tab: A, isVisible: false, host: chat })
  view.rerender({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(entry(A)).toMatchObject({ pages: 3, deferred: true })
  chat.resolve('failed')
  await settle()
  expect(entry(A)).toMatchObject({ pages: 2 })
  view.rerender({ tab: A, isVisible: false, host: chat })
  view.rerender({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(chat.reads).toBe(2)
  expect(entry(A)).toMatchObject({ pages: 3 })
})

it('a reader who scrolls before a queued retry frame keeps the bookmark waiting, with no further read', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  const chat = host(3)
  bookmark(A)
  const view = render({ tab: A, isVisible: true, host: chat })
  await settle()
  chat.resolve('superseded')
  await settle()
  expect(frames).toHaveLength(1)
  act(() => view.result.current.takeOver(false))
  act(() => frames[0](0))
  await settle()
  expect(chat.reads).toBe(1)
  expect(entry(A)).toMatchObject({ pages: 0, deferred: true })
  // The restore is over: nothing counts as restoring, and a reveal doesn't retry it.
  expect(view.result.current.restoring()).toBe(false)
  view.rerender({ tab: A, isVisible: false, host: chat })
  view.rerender({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(chat.reads).toBe(1)
  // A scroll that never left the newest rows keeps the bookmark.
  expect(entry(A)).toMatchObject({ messageId: 'deep', deferred: true })
})

it('a spent bookmark does not jump on a later reveal just because its row was loaded meanwhile', async () => {
  const chat = host(2)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(entry(A)).toMatchObject({ pages: 3, deferred: true })
  // Something else loads the bookmarked row while the view stays mounted.
  void chat.load()
  void chat.load()
  chat.resolve('applied')
  chat.resolve('applied')
  await settle()
  const steps = chat.steps
  view.rerender({ tab: A, isVisible: false, host: chat })
  view.rerender({ tab: A, isVisible: true, host: chat })
  await settle()
  expect(chat.steps).toBe(steps)
  expect(entry(A)).toMatchObject({ messageId: 'deep', pages: 3, deferred: true })
})

it('a wheel or scroll key that never leaves the newest rows keeps the bookmark; going up and back down retires it', async () => {
  for (const pages of [1, 3]) {
    const rows = rowsAway()
    const chat = host(5)
    bookmark(A, pages)
    const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: true })
    await settle()
    // A wheel or End key at the newest rows: input, but nothing moves.
    act(() => view.result.current.scrollByReader())
    view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: true })
    expect(entry(A)).toMatchObject({ messageId: 'deep', deferred: true })
    view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: true })
    await settle()
    // Up into older rows, then back down to the newest ones.
    act(() => view.result.current.scrollByReader())
    view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false })
    rows.dispatchEvent(new Event('scroll'))
    act(() => view.result.current.scrollByReader())
    view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: true })
    rows.dispatchEvent(new Event('scroll'))
    view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: true })
    expect(entry(A)).toBeUndefined()
    view.unmount()
    const reads = chat.reads
    render({ tab: A, isVisible: true, host: chat })
    await settle()
    expect(chat.reads).toBe(reads)
  }
})

it('an explicit navigation away leaves its own target as the place, without another scroll by the reader', async () => {
  const rows = rowsAway()
  const chat = host(5)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'older' })
  await settle()
  // A rail pick: the restore stops, and the landing's own scroll is captured at the picked row.
  act(() => view.result.current.takeOver(false))
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'picked' })
  rows.dispatchEvent(new Event('scroll'))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false, at: 'picked' })
  expect(entry(A)).toMatchObject({ messageId: 'picked', deferred: false })
})

it('a landing followed at once by a slot swap leaves the landed place for the outgoing chat, not the incoming rows', async () => {
  const rows = rowsAway()
  const chat = host(1)
  bookmark(A)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'incoming' })
  await settle()
  chat.resolve('applied')
  await settle()
  expect(entry(A)).toBeUndefined()
  view.rerender({ tab: B, isVisible: true, host: host(9), rows, atEnd: false, at: 'incoming' })
  expect(entry(A)).toMatchObject({ messageId: 'deep', offset: 12, deferred: false })
})

it('retiring to the newest rows and hiding at once never brings back an older captured place', async () => {
  const rows = rowsAway()
  const chat = host(5)
  bookmark(A, 3)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'older' })
  await settle()
  rows.dispatchEvent(new Event('scroll'))
  // Jump to latest or a send, then a hide before any frame captures the newest rows.
  act(() => view.result.current.takeOver(true))
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false, at: 'older' })
  expect(entry(A)).toBeUndefined()
})

it('a hide and reveal with no scroll, then a slot swap, leaves this chat its own place, not the incoming rows', async () => {
  const rows = rowsAway()
  const chat = host(9)
  const view = render({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'mine' })
  await settle()
  view.rerender({ tab: A, isVisible: false, host: chat, rows, atEnd: false, at: 'mine' })
  expect(entry(A)).toMatchObject({ messageId: 'mine' })
  view.rerender({ tab: A, isVisible: true, host: chat, rows, atEnd: false, at: 'mine' })
  await settle()
  // The incoming chat's rows replace these before the outgoing one's leave runs.
  rows.innerHTML = ''
  view.rerender({ tab: B, isVisible: true, host: host(9), rows, atEnd: false, at: 'incoming' })
  expect(entry(A)).toMatchObject({ messageId: 'mine', deferred: false })
})
