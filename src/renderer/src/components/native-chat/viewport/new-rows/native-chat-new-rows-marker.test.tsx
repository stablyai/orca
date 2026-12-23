// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import { useNativeChatOpeningPosition } from './use-native-chat-opening-position'
import { useNativeChatTranscriptScroll } from '../scroll/use-native-chat-transcript-scroll'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import { useNativeChatNewRowsMarker } from './native-chat-new-rows-marker'
import type * as WindowActivity from '@/lib/window-activity/use-window-active'

// Main reports the window active unless a test takes that away, so a shown transcript is being watched.
const focus = vi.hoisted(() => ({ windowActive: true, mainRelay: false }))
vi.mock('@/lib/window-activity/use-window-active', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowActivity>()
  return {
    // A test that sets mainRelay before rendering reads main's relay through the real hook throughout.
    useWindowActive: (shown: boolean) =>
      focus.mainRelay ? actual.useWindowActive(shown) : shown && focus.windowActive
  }
})

const TAB = { tabId: 'tab-1', worktreeId: 'wt-1' }
const NO_TURNS: ReadonlySet<string> = new Set()

function setTabs(ids: readonly string[]): void {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these checks read only a tab's id.
      [TAB.worktreeId]: ids.map((id) => ({ id }) as Tab)
    }
  })
}

const inTab = ({ children }: { children: ReactNode }) => (
  <NativeChatViewTabContext value={TAB}>{children}</NativeChatViewTabContext>
)

beforeEach(() => {
  focus.windowActive = true
  focus.mainRelay = false
  setTabs([TAB.tabId])
})
afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([TAB.tabId])
})

it('keeps no new-message place while marking new messages is off', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker reads only this setting.
  const settings = (on: boolean) => ({ nativeChatMarkNewMessages: on }) as never
  useAppStore.setState({ settings: settings(false) })
  renderHook(() => useNativeChatNewRowsMarker([], [], NO_TURNS, true, 'off'), { wrapper: inTab })
  expect(readNativeChatViewMemory(TAB, 'new-rows:off')).toBeUndefined()
  useAppStore.setState({ settings: settings(true) })
  renderHook(() => useNativeChatNewRowsMarker([], [], NO_TURNS, false, 'on'), { wrapper: inTab })
  expect(readNativeChatViewMemory(TAB, 'new-rows:on')).toBeDefined()
})

it("switching transcripts in one view keeps each transcript's own place", () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker reads only this setting.
  useAppStore.setState({ settings: { nativeChatMarkNewMessages: true } as never })
  const position = { sequence: 1, index: 0 }
  const subagentMissed = { key: 'row-x', after: position, through: position }
  writeNativeChatViewMemory(TAB, 'new-rows:sub', {
    watching: true,
    left: null,
    missed: subagentMissed
  })
  const view = renderHook(
    ({ transcript }: { transcript: string }) =>
      useNativeChatNewRowsMarker([], [], NO_TURNS, true, transcript),
    { wrapper: inTab, initialProps: { transcript: 'main' } }
  )
  view.rerender({ transcript: 'sub' })
  expect(readNativeChatViewMemory<{ missed: unknown }>(TAB, 'new-rows:main')?.missed).toBeNull()
  expect(readNativeChatViewMemory<{ missed: unknown }>(TAB, 'new-rows:sub')?.missed).toEqual(
    subagentMissed
  )
})

// One turn: a prompt, tool steps, then the final reply.
const turnRows = ['ask', 'step-1', 'step-2', 'step-3', 'reply'].map(
  (id, index): NativeChatMessage => ({
    id,
    role: index === 0 ? 'user' : 'assistant',
    source: 'transcript',
    timestamp: index,
    journalPosition: { sequence: index + 1, index: 0 },
    blocks: [
      { type: 'text', text: `Row ${id}.` },
      ...(id.startsWith('step')
        ? [
            {
              type: 'tool-call' as const,
              name: 'Bash',
              input: {},
              callId: id,
              state: 'completed' as const
            }
          ]
        : [])
    ]
  })
)

function expandedTurns(expanded: boolean): ReadonlySet<string> {
  return expanded ? new Set(['ask']) : NO_TURNS
}

function turnSlots(
  rowCount: number,
  { settled, expanded, merged }: { settled: boolean; expanded: boolean; merged?: string }
) {
  const messages = turnRows
    .slice(0, rowCount)
    .map((row) => (row.id === merged ? { ...row, mergedInto: 'reply' } : row))
  const worked = { startedAt: 0, thinking: false, workedSeconds: 30 }
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => 'ask'),
    liveTurnKey: 'ask',
    receipts: new Map(),
    turnStatuses: {
      active: settled ? worked : { startedAt: 0, thinking: false, workedSeconds: null },
      completedByTurn: settled ? { ask: worked } : {}
    },
    turnDiffs: new Map(),
    expandedTurnKeys: expandedTurns(expanded),
    isWorking: !settled,
    lifecycleWorking: false
  })
}

it('keeps the mark on the folded turn bar, and through a leave and return, until the turn opens', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker reads only this setting.
  useAppStore.setState({ settings: { nativeChatMarkNewMessages: true } as never })
  type FoldProps = { slots: ReturnType<typeof turnSlots>; shown: boolean; expanded?: boolean }
  const initialProps: FoldProps = {
    slots: turnSlots(2, { settled: false, expanded: false }),
    shown: true
  }
  const view = renderHook(
    ({ slots, shown, expanded = false }: FoldProps) =>
      useNativeChatNewRowsMarker(slots, [], expandedTurns(expanded), shown, 'fold'),
    { wrapper: inTab, initialProps }
  )
  view.rerender({ slots: turnSlots(2, { settled: false, expanded: false }), shown: false })
  view.rerender({ slots: turnSlots(3, { settled: false, expanded: false }), shown: true })
  expect(view.result.current.marker).toMatchObject({ key: 'step-2', place: 'above-row' })
  // The turn settles and folds the marked step away.
  const folded = turnSlots(5, { settled: true, expanded: false })
  view.rerender({ slots: folded, shown: true })
  expect(view.result.current.marker).toMatchObject({ key: 'ask', place: 'above-turn-bar' })
  view.rerender({ slots: folded, shown: false })
  view.rerender({ slots: folded, shown: true })
  view.rerender({
    slots: turnSlots(5, { settled: true, expanded: true }),
    shown: true,
    expanded: true
  })
  expect(view.result.current.marker).toMatchObject({ key: 'step-2', place: 'above-row' })
  // In an open turn, a marked row merged into a newer one leaves no mark above rows already read.
  view.rerender({
    slots: turnSlots(5, { settled: true, expanded: true, merged: 'step-2' }),
    shown: true,
    expanded: true
  })
  expect(view.result.current.marker).toBeUndefined()
})

it('opens once per visit and returns control to the reader even as the turn grows', () => {
  const element = document.createElement('div')
  Object.defineProperties(element, { clientHeight: { value: 400 }, scrollHeight: { value: 2400 } })
  const scrollRef = { current: element }
  const noop = () => {}
  const rows = (count: number) => turnSlots(count, { settled: false, expanded: true })
  const initialProps = { count: 2, ready: true, shown: true }
  const useVisit = ({ count, ready, shown }: typeof initialProps) => {
    const slots = rows(count)
    const scroll = useNativeChatTranscriptScroll({
      scrollRef,
      contentRef: { current: null },
      itemCount: slots.length,
      isWorking: true,
      showsTailRow: false,
      isVisible: shown,
      alignToViewportTop: (row) => {
        element.scrollTop = Number(row.dataset.index) * 500
      },
      isAlignPending: () => false,
      scrollToEnd: () => {
        element.scrollTop = 2000
      },
      restoreScrollOffset: (offset) => {
        element.scrollTop = offset
      },
      consumeProgrammaticScroll: () => false,
      reconcileReaderScroll: noop
    })
    useNativeChatOpeningPosition({
      transcriptKey: 'opening',
      isVisible: shown,
      ready,
      slots,
      waitingSlots: [],
      readerAtEnd: scroll.readerAtEnd,
      jumpToMessage: (id) => {
        const row = document.createElement('div')
        row.dataset.index = String(nativeChatSlotIndexOf(slots, id))
        scroll.scrollMessageToTop(row)
      }
    })
    return scroll
  }
  useAppStore.setState({ settings: null })
  const legacy = renderHook(useVisit, { initialProps })
  expect(element.scrollTop).toBe(2000)
  legacy.unmount()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the opening preference is read.
  useAppStore.setState({ settings: { nativeChatOpenAtFirstUnread: true } as never })
  const view = renderHook(useVisit, { initialProps, wrapper: inTab })
  expect(element.scrollTop).toBe(0)
  element.scrollTop = 185
  view.rerender({ ...initialProps, count: 3 })
  expect(element.scrollTop).toBe(185)
  act(() => view.result.current.scrollToBottom())
  expect(element.scrollTop).toBe(2000)
  view.rerender({ ...initialProps, count: 3, shown: false })
  view.rerender({ ...initialProps, count: 3, ready: false })
  view.rerender({ ...initialProps, count: 5 })
  expect(element.scrollTop).toBe(1500)
  expect(view.result.current.isFollowingEnd()).toBe(false)
  act(() => view.result.current.scrollToBottom())
  view.rerender({ ...initialProps, count: 5, shown: false })
  view.rerender({ ...initialProps, count: 5 })
  expect(element.scrollTop).toBe(2000)
  expect(view.result.current.isFollowingEnd()).toBe(true)
})

type ReturnProps = { slots: ReturnType<typeof turnSlots>; shown: boolean }

function watchedTurn() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the marker reads only this setting.
  useAppStore.setState({ settings: { nativeChatMarkNewMessages: true } as never })
  return renderHook(
    ({ slots, shown }: ReturnProps) =>
      useNativeChatNewRowsMarker(slots, [], NO_TURNS, shown, 'return'),
    {
      wrapper: inTab,
      initialProps: { slots: turnSlots(2, { settled: false, expanded: false }), shown: true }
    }
  )
}

// Why: a browser pane's webview takes document focus without a blur while the window stays active,
// so a reader working beside the chat in Orca is still watching it.
it('keeps watching while focus sits in a browser pane in the same window, as rows stream', () => {
  const view = watchedTurn()
  const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  try {
    view.rerender({ slots: turnSlots(3, { settled: false, expanded: false }), shown: true })
    view.rerender({ slots: turnSlots(4, { settled: false, expanded: false }), shown: true })
  } finally {
    hasFocus.mockRestore()
  }
  // Focus comes back from the pane: the rows were watched arriving, so none is marked as missed.
  view.rerender({ slots: turnSlots(4, { settled: false, expanded: false }), shown: true })
  expect(view.result.current.marker).toBeUndefined()
})

it('marks what came while the OS window was inactive', () => {
  const view = watchedTurn()
  focus.windowActive = false
  view.rerender({ slots: turnSlots(2, { settled: false, expanded: false }), shown: true })
  view.rerender({ slots: turnSlots(4, { settled: false, expanded: false }), shown: true })
  expect(view.result.current.marker).toBeUndefined()
  focus.windowActive = true
  view.rerender({ slots: turnSlots(4, { settled: false, expanded: false }), shown: true })
  expect(view.result.current.marker).toMatchObject({ key: 'step-2' })
})

it('counts a hidden chat as away while the window stays active', () => {
  const view = watchedTurn()
  view.rerender({ slots: turnSlots(2, { settled: false, expanded: false }), shown: false })
  view.rerender({ slots: turnSlots(3, { settled: false, expanded: false }), shown: false })
  view.rerender({ slots: turnSlots(3, { settled: false, expanded: false }), shown: true })
  expect(view.result.current.marker).toMatchObject({ key: 'step-2' })
})

// Why: a chat shown again in an active window must not wait on main to count the reader present, or a
// row arriving in that wait reads as missed.
it("keeps a chat shown again watched while main's answer is held, and still marks a real away", async () => {
  focus.mainRelay = true
  let report: (active: boolean) => void = () => {}
  const answers: ((active: boolean) => void)[] = []
  vi.stubGlobal('api', {
    ui: {
      onWindowActiveChanged: (callback: (active: boolean) => void) => {
        report = callback
        return () => {}
      },
      isWindowActive: () => new Promise<boolean>((resolve) => answers.push(resolve))
    }
  })
  try {
    const view = watchedTurn()
    await act(async () => answers[0]?.(true))
    view.rerender({ slots: turnSlots(2, { settled: false, expanded: false }), shown: false })
    view.rerender({ slots: turnSlots(2, { settled: false, expanded: false }), shown: true })
    // A row arrives while any answer main still owes is held, and only then does it come.
    view.rerender({ slots: turnSlots(3, { settled: false, expanded: false }), shown: true })
    await act(async () => answers.at(-1)?.(true))
    view.rerender({ slots: turnSlots(3, { settled: false, expanded: false }), shown: true })
    expect(view.result.current.marker).toBeUndefined()

    act(() => report(false))
    view.rerender({ slots: turnSlots(4, { settled: false, expanded: false }), shown: true })
    act(() => report(true))
    view.rerender({ slots: turnSlots(4, { settled: false, expanded: false }), shown: true })
    expect(view.result.current.marker).toMatchObject({ key: 'step-3' })
  } finally {
    vi.unstubAllGlobals()
  }
})
