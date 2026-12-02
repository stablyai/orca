// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useMemo, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

const TAB = { tabId: 'tab-a', worktreeId: 'wt' }
const KEY = 'reading-position:t'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigation reads only a message's id.
const message = (id: string) => ({ id }) as NativeChatMessage
const slot = (id: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: slot lookups read only the kind and message id.
  ({ kind: 'message', message: message(id) }) as NativeChatTranscriptSlot

/** A chat whose bookmarked row sits `depth` pages back among `pages` older pages; a page in flight is shared. */
function chat(depth: number, pages = depth, superseded = 0) {
  let loaded = 0
  let inFlight: Promise<NativeChatOlderPageResult> | null = null
  return {
    reads: 0,
    load(): Promise<NativeChatOlderPageResult> {
      if (inFlight) {
        return inFlight
      }
      this.reads += 1
      const supersedes = this.reads <= superseded
      inFlight = Promise.resolve().then(() => {
        inFlight = null
        if (supersedes) {
          return 'superseded'
        }
        if (loaded >= pages) {
          return 'exhausted'
        }
        loaded += 1
        return 'applied'
      })
      return inFlight
    },
    slots: (): NativeChatTranscriptSlot[] =>
      loaded >= depth ? [slot('deep'), slot('end')] : [slot('end')]
  }
}

type Chat = ReturnType<typeof chat>
type View = {
  chat: Chat
  subagentId?: string | null
  roster?: StructuredAgentSubagentRoster
  journalItems?: AgentJournalRenderItem[]
  conversation?: NativeChatMessage[]
  waitingSlots?: NativeChatTranscriptSlot[]
  container?: HTMLDivElement
  isVisible?: boolean
  atEnd?: boolean
}

function renderNavigation(view: View) {
  const spies = {
    hold: vi.fn(),
    release: vi.fn(),
    toBottom: vi.fn(),
    toTop: vi.fn(),
    leavesEnd: vi.fn()
  }
  const hook = renderHook(
    () => {
      const slots = view.chat.slots()
      const request = useNativeChatNavigationRequest(slots)
      // Stable across renders, as the transcript's own scroller ref is.
      const scrollRef = useMemo(() => ({ current: view.container ?? null }), [])
      return useNativeChatNavigation({
        request,
        rail: { items: [], onActivate: () => {} },
        slots,
        waitingSlots: view.waitingSlots ?? [],
        conversation: view.conversation ?? [],
        subagentRows: new Map(),
        roster: view.roster,
        journalItems: view.journalItems ?? [],
        subagentId: view.subagentId ?? null,
        sessionKey: 'session',
        transcriptKey: 't',
        sessionId: 'session',
        isVisible: view.isVisible ?? true,
        loadEarlier: () => view.chat.load(),
        holdHistory: spies.hold,
        releaseHistory: spies.release,
        scrollRef,
        scrollMessageToTop: spies.toTop,
        readerLeavesEnd: spies.leavesEnd,
        readerAtEnd: () => view.atEnd ?? true,
        scrollToBottom: spies.toBottom
      })
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
      )
    }
  )
  return { ...hook, spies }
}

function bookmark(pages = 0): void {
  writeNativeChatViewMemory(TAB, KEY, {
    messageId: 'deep',
    offset: 12,
    epoch: 1,
    pages,
    deferred: false
  })
}

const entry = () => readNativeChatViewMemory<{ pages: number; deferred: boolean }>(TAB, KEY)

async function settle(): Promise<void> {
  for (let tick = 0; tick < 40; tick++) {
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
      wt: [{ id: TAB.tabId } as Tab]
    }
  })
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
  vi.unstubAllGlobals()
})

it('keeps a bookmark deeper than three pages, and a later return with its pages spent reads nothing', async () => {
  const deep = chat(5)
  bookmark()
  const first = renderNavigation({ chat: deep })
  await settle()
  expect(deep.reads).toBe(3)
  expect(entry()).toMatchObject({ messageId: 'deep', offset: 12, pages: 3, deferred: true })
  expect(first.spies.toBottom).toHaveBeenCalledTimes(1)
  first.unmount()

  const again = renderNavigation({ chat: deep })
  await settle()
  expect(deep.reads).toBe(3)
  expect(again.spies.hold).not.toHaveBeenCalled()
  expect(again.spies.release).not.toHaveBeenCalled()
  expect(again.spies.toBottom).not.toHaveBeenCalled()
  expect(entry()).toMatchObject({ pages: 3, deferred: true })
})

it('a subagent view still pages to its spawn after an unreached restore, as many pages as before', async () => {
  const deep = chat(5, 8)
  bookmark()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the history step reads only the spawn's sequence.
  const roster = new Map([
    ['agent', { rosterPosition: { sequence: 1 } }]
  ]) as unknown as StructuredAgentSubagentRoster
  renderNavigation({ chat: deep, subagentId: 'agent', roster })
  await settle()
  // Three restore pages, then the subagent's own paging until history runs out.
  expect(deep.reads).toBe(9)
})

it('a page already loading when the restore starts is joined and charged once; the bookmark stays', async () => {
  const deep = chat(5)
  bookmark()
  void deep.load()
  renderNavigation({ chat: deep })
  await settle()
  expect(deep.reads).toBe(3)
  expect(entry()).toMatchObject({ pages: 3, deferred: true })
})

it('lands on a pending prompt, a waiting row or a collapsed row without reading history', async () => {
  const none = chat(9)
  bookmark()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the jump reads only the item's id and pending state.
  const prompt = {
    itemId: 'deep',
    body: { kind: 'approval', resolution: { state: 'pending' } }
  } as unknown as AgentJournalRenderItem
  const pending = renderNavigation({ chat: none, journalItems: [prompt] })
  await settle()
  expect(entry()).toBeUndefined()
  pending.unmount()

  bookmark()
  const container = document.createElement('div')
  container.innerHTML = '<div data-native-chat-waiting-index="0"></div>'
  const waiting = renderNavigation({ chat: none, waitingSlots: [slot('deep')], container })
  await settle()
  expect(waiting.spies.toTop).toHaveBeenCalledTimes(1)
  expect(entry()).toBeUndefined()
  waiting.unmount()

  bookmark()
  renderNavigation({ chat: none, conversation: [message('deep')] })
  await settle()
  expect(entry()).toBeUndefined()
  expect(none.reads).toBe(0)
})

it('a spent bookmark in a subagent view leaves the spawn paging to the existing open path, with no release or scroll', async () => {
  const deep = chat(5, 8)
  bookmark(3)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the history step reads only the spawn's sequence.
  const roster = new Map([
    ['agent', { rosterPosition: { sequence: 1 } }]
  ]) as unknown as StructuredAgentSubagentRoster
  const view = renderNavigation({ chat: deep, subagentId: 'agent', roster })
  await settle()
  // The subagent open effect pages all eight pages and the final exhausted read; the restore reads none.
  expect(deep.reads).toBe(9)
  expect(view.spies.release).not.toHaveBeenCalled()
  expect(view.spies.toBottom).not.toHaveBeenCalled()
  expect(entry()).toMatchObject({ pages: 3, deferred: true })
})

it('a spent bookmark on a collapsed row is cleared with no read, release or scroll', async () => {
  const none = chat(9)
  bookmark(3)
  const view = renderNavigation({ chat: none, conversation: [message('deep')] })
  await settle()
  expect(entry()).toBeUndefined()
  expect(none.reads).toBe(0)
  expect(view.spies.release).not.toHaveBeenCalled()
  expect(view.spies.toBottom).not.toHaveBeenCalled()
})

it('a subagent view whose queued restore retry gave way to the reader opens normally on the next reveal', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  const deep = chat(5, 8, 1)
  bookmark()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the history step reads only the spawn's sequence.
  const roster = new Map([
    ['agent', { rosterPosition: { sequence: 1 } }]
  ]) as unknown as StructuredAgentSubagentRoster
  const view: View = { chat: deep, subagentId: 'agent', roster }
  const navigation = renderNavigation(view)
  await settle()
  expect(deep.reads).toBe(1)
  expect(frames).toHaveLength(1)
  act(() => navigation.result.current.readerTookOver())
  act(() => frames[0](0))
  await settle()
  view.isVisible = false
  navigation.rerender()
  view.isVisible = true
  navigation.rerender()
  await settle()
  // No restore retry: the superseded read, then the subagent's own paging to its spawn and the exhausted read.
  expect(deep.reads).toBe(10)
  // The reader's scroll never left the newest rows, so the bookmark still waits.
  expect(entry()).toMatchObject({ messageId: 'deep', pages: 0, deferred: true })
})

it('a rail pick, Jump to latest or a send supersedes a restore and its queued retry; only the newest-rows moves retire the bookmark', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a rail pick reads only the item's id and slot.
  const pick = { id: 'end', slotIndex: 0 } as unknown as Parameters<
    ReturnType<typeof useNativeChatNavigation>['selectRailItem']
  >[0]
  const cases = [
    { act: (n: ReturnType<typeof useNativeChatNavigation>) => n.selectRailItem(pick), kept: true },
    { act: (n: ReturnType<typeof useNativeChatNavigation>) => n.jumpToLatest(), kept: false },
    { act: (n: ReturnType<typeof useNativeChatNavigation>) => n.readerSent(), kept: false }
  ]
  for (const step of cases) {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    const deep = chat(5, 8, 1)
    bookmark()
    const navigation = renderNavigation({ chat: deep })
    await settle()
    expect(frames).toHaveLength(1)
    act(() => step.act(navigation.result.current))
    // The retry frame fires anyway: nothing more is read.
    act(() => frames[0](0))
    await settle()
    expect(deep.reads).toBe(1)
    if (step.kept) {
      expect(entry()).toMatchObject({ messageId: 'deep', deferred: true })
    } else {
      expect(entry()).toBeUndefined()
    }
    navigation.unmount()
  }
})

it('a restore whose every try was superseded lets go of the history hold it took', async () => {
  const deep = chat(5, 8, 5)
  bookmark()
  const navigation = renderNavigation({ chat: deep })
  await settle()
  expect(deep.reads).toBe(5)
  expect(navigation.spies.hold).toHaveBeenCalled()
  expect(navigation.spies.release).toHaveBeenCalledTimes(1)
  expect(entry()).toMatchObject({ pages: 0, deferred: true })
})

it('a spent bookmark lands on a later return once its row is loaded, even when subagent paging loaded it', async () => {
  const deep = chat(5, 8)
  bookmark(3)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the history step reads only the spawn's sequence.
  const roster = new Map([
    ['agent', { rosterPosition: { sequence: 1 } }]
  ]) as unknown as StructuredAgentSubagentRoster
  const first = renderNavigation({ chat: deep, subagentId: 'agent', roster })
  await settle()
  // The subagent's own paging loaded the bookmarked row; this mount does not move to it.
  expect(entry()).toMatchObject({ pages: 3, deferred: true })
  first.unmount()
  const again = renderNavigation({ chat: deep, subagentId: 'agent', roster })
  await settle()
  expect(entry()).toBeUndefined()
  expect(again.spies.release).not.toHaveBeenCalled()
})

it('a bot link supersedes a restore and its queued retry, and lands as it always did', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  const deep = chat(5, 8, 1)
  bookmark()
  renderNavigation({ chat: deep })
  await settle()
  expect(frames).toHaveLength(1)
  // A link to a row already loaded.
  act(() => useBotLinkItemTarget.setState({ target: { sessionId: 'session', itemId: 'end' } }))
  await settle()
  act(() => frames[0](0))
  await settle()
  expect(deep.reads).toBe(1)
  expect(useBotLinkItemTarget.getState().target).toBeNull()
  expect(entry()).toMatchObject({ messageId: 'deep', deferred: true })
})

it('a rail pick or diff reveal that needs no scroll still leaves its target as the place', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a rail pick reads only the item's id and slot.
  const pick = { id: 'end', slotIndex: 0 } as unknown as Parameters<
    ReturnType<typeof useNativeChatNavigation>['selectRailItem']
  >[0]
  const steps = [
    (n: ReturnType<typeof useNativeChatNavigation>) => n.selectRailItem(pick),
    (n: ReturnType<typeof useNativeChatNavigation>) =>
      n.revealDiff({ messageId: 'end', editKey: 'edit', fileIndex: 0 })
  ]
  for (const step of steps) {
    bookmark(3)
    const view: View = { chat: chat(9) }
    const navigation = renderNavigation(view)
    await settle()
    expect(entry()).toMatchObject({ messageId: 'deep', deferred: true })
    act(() => step(navigation.result.current))
    view.isVisible = false
    navigation.rerender()
    expect(entry()).toMatchObject({ messageId: 'end', offset: 0, deferred: false })
    navigation.unmount()
  }
})

async function linkToNewestThenHide(captured: boolean): Promise<void> {
  bookmark(3)
  const container = document.createElement('div')
  container.innerHTML = '<div data-native-chat-window><div data-index="0"></div></div>'
  const view: View = { chat: chat(9), container }
  const navigation = renderNavigation(view)
  await settle()
  expect(entry()).toMatchObject({ messageId: 'deep', deferred: true })
  if (captured) {
    // An older place captured before the link, with no frame after it.
    view.atEnd = false
    act(() => navigation.result.current.readerTookOver())
    container.dispatchEvent(new Event('scroll'))
  }
  act(() => useBotLinkItemTarget.setState({ target: { sessionId: 'session' } }))
  view.isVisible = false
  navigation.rerender()
  expect(entry()).toBeUndefined()
  expect(navigation.spies.toBottom).toHaveBeenCalled()
}

it('a bot link to the newest rows retires a waiting bookmark, so a hide right after keeps nothing', async () => {
  await linkToNewestThenHide(false)
})

it('a bot link to the newest rows after an older place was captured never brings that place back on hide', async () => {
  await linkToNewestThenHide(true)
})
