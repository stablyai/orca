import { useLayoutEffect, useState } from 'react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { projectStructuredAgentStartItem } from '#shared/native-chat/transcript/messages/structured-agent-start-projection'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import { NativeChatMessageList } from '@/components/native-chat/NativeChatMessageList'
import type { NativeChatLiveSession } from '@/components/native-chat/session/terminal/read/native-chat-live-session-contract'

type Shown = {
  messages: NativeChatMessage[]
  isWorking: boolean
  readCurrent?: boolean
  /** Draws this subagent's rows in its sheet. */
  sheetAgentId?: string
  /** Names the step a history play is on. */
  phase?: string
  paging?: Partial<
    Pick<
      NativeChatLiveSession,
      'hasMore' | 'loadingEarlier' | 'olderHistoryGeneration' | 'transcriptGeneration'
    >
  >
  journalItems?: AgentJournalRenderItem[]
}

/** What one frame painted, in px from the top of the scroller. */
export type HistoryFrame = {
  phase: string
  scrollTop: number
  /** Distance left to the end. */
  toEnd: number
  columnTop: number | null
  /** The top of each row whose words are in view. */
  rows: Record<string, number>
  /** How much of the height no row covers. */
  barePx: number
  latest: boolean
  older: boolean
  manual: boolean
  /** Whether older pages can still be asked for. */
  offersOlder: boolean
  /** The number on each bot fold in view, by row. */
  folds: Record<string, number>
  tasks: string[]
  selected: { text: string; top: number } | null
  /** Earlier pages asked for so far. */
  requests: number
}

type HistoryPlay = 'shortPage' | 'slowOpen' | 'reading' | 'gap'

/** Reads each frame after the page's own size observers, and hands over its last read once painted. */
export function watchFrames<T>(
  read: (scroller: HTMLElement) => T,
  onPainted: (painted: T) => void
): () => void {
  let last: { painted: T } | null = null
  const observer = new ResizeObserver(() => {
    last = { painted: read(document.querySelector<HTMLElement>('[data-native-chat-scroll]')!) }
  })
  const probe = document.body.appendChild(document.createElement('div'))
  observer.observe(probe)
  const observed = new Set<Element>()
  let ticks = 0
  let request = 0
  const frame = () => {
    for (const part of ['[data-native-chat-window]', '[data-native-chat-transcript-column]']) {
      const element = document.querySelector(part)
      if (element && !observed.has(element)) {
        observed.add(element)
        observer.observe(element)
      }
    }
    if (last) {
      onPainted(last.painted)
      last = null
    }
    ticks += 1
    probe.style.height = `${1 + (ticks % 2)}px`
    request = requestAnimationFrame(frame)
  }
  frame()
  return () => {
    cancelAnimationFrame(request)
    observer.disconnect()
    probe.remove()
  }
}

const rounded = (px: number) => Math.round(px * 10) / 10

/** Where these words are drawn inside the view, or null when hidden, clipped or faded out. */
function drawnWords(node: Node, view: { top: number; bottom: number }): DOMRect | null {
  const words = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  while (words.nextNode()) {
    const text = words.currentNode
    const parent = text.parentElement
    if (!text.textContent?.trim() || !parent?.checkVisibility({ opacityProperty: true })) {
      continue
    }
    const range = document.createRange()
    range.selectNode(text)
    const rect = range.getBoundingClientRect()
    const box = parent.getBoundingClientRect()
    const width = Math.min(rect.right, box.right) - Math.max(rect.left, box.left)
    const top = Math.max(rect.top, box.top, view.top)
    const bottom = Math.min(rect.bottom, box.bottom, view.bottom)
    // Text only a screen reader gets sits in a 1px box.
    if (width > 1 && bottom - top > 1) {
      return rect
    }
  }
  return null
}

function readHistoryFrame(scroller: HTMLElement, phase: string, requests: number): HistoryFrame {
  const box = scroller.getBoundingClientRect()
  const fade = Number.parseFloat(
    getComputedStyle(scroller).getPropertyValue('--native-chat-dock-fade')
  )
  const view = { top: box.top, bottom: box.bottom - fade }
  const draws = (selector: string) => {
    const element = scroller.querySelector(selector)
    return element !== null && drawnWords(element, view) !== null
  }
  const rows: HistoryFrame['rows'] = {}
  const folds: HistoryFrame['folds'] = {}
  const tasks: string[] = []
  let covered = { top: box.bottom, bottom: box.top }
  for (const row of scroller.querySelectorAll<HTMLElement>('[data-native-chat-row-key]')) {
    const key = row.dataset.nativeChatRowKey
    if (!key || !drawnWords(row, view)) {
      continue
    }
    const { top, bottom } = row.getBoundingClientRect()
    rows[key] = rounded(top - box.top)
    covered = {
      top: Math.min(covered.top, Math.max(top, box.top)),
      bottom: Math.max(covered.bottom, Math.min(bottom, box.bottom))
    }
    const count = row.querySelector('[data-native-chat-bot-fold-count]')
    if (count && drawnWords(count, view)) {
      folds[key] = Number.parseInt(count.textContent ?? '', 10)
      continue
    }
    const words = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
    while (words.nextNode()) {
      const task = /Task number \d+/.exec(words.currentNode.textContent ?? '')?.[0]
      const parent = words.currentNode.parentElement
      if (task && parent && !tasks.includes(task) && drawnWords(parent, view)) {
        tasks.push(task)
      }
    }
  }
  const selection = getSelection()
  const column = scroller.querySelector('[data-native-chat-transcript-column]')
  return {
    phase,
    scrollTop: scroller.scrollTop,
    toEnd: rounded(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
    columnTop: column && rounded(column.getBoundingClientRect().top - box.top),
    rows,
    barePx: rounded(box.height - Math.max(0, covered.bottom - covered.top)),
    latest: draws('[data-native-chat-latest-loading]'),
    older: draws('[data-native-chat-older-history] [role=status]'),
    manual: draws('[data-native-chat-older-history] button'),
    offersOlder: scroller.querySelector('[data-native-chat-older-history]') !== null,
    folds,
    tasks,
    selected:
      selection && !selection.isCollapsed
        ? {
            text: selection.toString(),
            top: rounded(selection.getRangeAt(0).getBoundingClientRect().top - box.top)
          }
        : null,
    requests
  }
}

const message = (
  index: number,
  text: string,
  role: NativeChatMessage['role'] = index % 2 === 0 ? 'user' : 'assistant'
): NativeChatMessage => ({
  id: `m${index}`,
  role,
  blocks: [{ type: 'text', text }],
  source: 'transcript',
  state: 'completed',
  timestamp: Date.parse('2026-12-04T09:00:00Z') + index * 30_000,
  journalPosition: { sequence: index, index: 0 },
  journalRevision: 1
})
const answer = (index: number) => message(index, `Completed answer ${index}.`, 'assistant')
const numbered = (from: number, count: number) =>
  Array.from({ length: count }, (_, at) =>
    message(
      from + at,
      `Row ${from + at}. ${'The importer checks its columns. '.repeat(1 + (((from + at) * 7) % 9))}`
    )
  )
const start = (sequence: number, dispatchId = `d${sequence}`): AgentJournalRenderItem => ({
  itemId: `i${sequence}`,
  revision: 1,
  sequence,
  observedAt: Date.parse('2026-12-04T09:00:00Z') + sequence * 1000,
  turnScope: { kind: 'thread' },
  body: {
    kind: 'agent-start',
    dispatchId,
    task: `Task number ${sequence}`,
    worker: {
      party: {
        address: `term_${dispatchId}`,
        terminalHandle: `term_${dispatchId}`,
        orcaSessionId: null
      },
      name: `Worker ${dispatchId}`
    }
  }
})
const starts = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, at) => start(from + at))
/** Journal records with the rows they draw. */
const recorded = (journalItems: AgentJournalRenderItem[]) => ({
  journalItems,
  messages: journalItems.flatMap((item) => projectStructuredAgentStartItem(item) ?? [])
})

class NeverCame extends Error {}

/** Hands a chat its pages one at a time, moving on only from what the page has committed and painted. */
function createHistory(show: (next: Shown) => void) {
  let shown: Shown = { messages: [], isWorking: false }
  let committed = shown
  let pending: {
    shouldStop?: () => boolean
    resolve: (result: 'applied' | 'superseded') => void
  } | null = null
  let requests = 0
  let frames: HistoryFrame[] = []

  const until = async (what: string, done: () => boolean) => {
    const end = performance.now() + 5000
    while (!done()) {
      if (performance.now() > end) {
        const labels = frames.map(
          ({ latest, older }) => `${latest ? 'latest' : ''}${older ? 'older' : ''}`
        )
        const turns = labels.filter((label, at) => label !== labels[at - 1])
        throw new NeverCame(
          `${what} never came; labels ${JSON.stringify(turns)}; last frame ${JSON.stringify(frames.at(-1))}`
        )
      }
      await new Promise(requestAnimationFrame)
    }
  }
  const settle = (count = 4) => {
    const end = frames.length + count
    return until('the next frame', () => frames.length >= end)
  }
  const hold = async (ms: number) => {
    const end = performance.now() + ms
    while (performance.now() < end) {
      await settle(1)
    }
  }
  const publish = ({ paging, ...next }: Partial<Shown>) => {
    shown = { ...shown, ...next, paging: { ...shown.paging, ...paging } }
    show(shown)
  }
  /** Publishes one step and waits until a frame painted it. */
  const advance = (phase: string, next: Partial<Shown> = {}) => {
    publish({ ...next, phase })
    return until(`a frame of ${phase}`, () => frames.at(-1)?.phase === phase)
  }
  const loadEarlier: NativeChatLiveSession['loadEarlier'] = (options) =>
    new Promise((resolve) => {
      requests += 1
      pending = { shouldStop: options?.shouldStop, resolve }
      publish({ paging: { loadingEarlier: true } })
    })
  // A page answered before its loading state commits leaves no render that asks for the next.
  const requested = () =>
    until(
      'a request for an earlier page',
      () => pending !== null && document.querySelector('[data-loading="true"]') !== null
    )
  const release = async (phase: string, page: Partial<Shown>, hasMore: boolean) => {
    const { shouldStop, resolve } = pending!
    pending = null
    const stopped = shouldStop?.() === true
    const landed = advance(
      phase,
      stopped
        ? { paging: { loadingEarlier: false } }
        : {
            messages: [...(page.messages ?? []), ...shown.messages],
            ...(page.journalItems && {
              journalItems: [...page.journalItems, ...(shown.journalItems ?? [])]
            }),
            paging: { loadingEarlier: false, hasMore }
          }
    )
    resolve(stopped ? 'superseded' : 'applied')
    await landed
  }
  const wheelUp = (): Promise<void> => Reflect.get(window, 'wheelUp')()

  const plays: Record<HistoryPlay, () => Promise<void>> = {
    shortPage: async () => {
      await advance('open', { messages: [answer(100)], paging: { hasMore: true } })
      await requested()
      const row = document.querySelector('[data-native-chat-row-key="m100"]')!
      const words = document
        .createTreeWalker(row, NodeFilter.SHOW_TEXT, (text) =>
          text.textContent?.includes('answer') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        )
        .nextNode()!
      const from = words.textContent!.indexOf('answer')
      getSelection()!.setBaseAndExtent(words, from, words, from + 6)
      await advance('selected')
      await settle()
      await release('selected, page back', { messages: [answer(99)] }, true)
      await settle()
      await advance('clearing')
      getSelection()!.removeAllRanges()
      for (const index of [99, 98, 97, 96]) {
        await requested()
        await release(`page ${index}`, { messages: [answer(index)] }, true)
      }
      await until('the end of the automatic pages', () => pending !== null || frames.at(-1)!.manual)
      await advance('filled')
      await settle()
      await advance('wheel')
      await wheelUp()
      await requested()
      await release('exhausted', { messages: [answer(95)] }, false)
      await settle()
    },
    slowOpen: async () => {
      await advance('cached', {
        messages: [message(100, 'Check the importer.'), message(101, 'Cached short reply.')],
        isWorking: true,
        readCurrent: false,
        paging: { hasMore: true }
      })
      await until('the latest loading text', () => frames.at(-1)!.latest)
      await requested()
      await hold(350)
      await release('filled', { messages: numbered(80, 20) }, false)
      await settle()
      await advance('landed', {
        messages: [...shown.messages, message(102, 'Landed reply. '.repeat(40))],
        readCurrent: true
      })
      await until('the end of the latest loading text', () => !frames.at(-1)!.latest)
      await settle()
    },
    reading: async () => {
      await advance('open', { messages: numbered(200, 40), paging: { hasMore: true } })
      await settle()
      const scroller = document.querySelector('[data-native-chat-scroll]')!
      for (let turns = 0; turns < 20 && scroller.scrollTop > 0; turns += 1) {
        await wheelUp()
        await settle(2)
      }
      await until('the top of the page', () => scroller.scrollTop === 0)
      await requested()
      await settle(10)
      await advance('held')
      await settle()
      await release('prepended', { messages: numbered(100, 100) }, false)
      await settle(20)
    },
    gap: async () => {
      await advance('nine', {
        ...recorded(starts(101, 109)),
        readCurrent: false,
        paging: { hasMore: true, transcriptGeneration: 1 }
      })
      await requested()
      await release('prepended', recorded(starts(62, 100)), false)
      await settle()
      await advance('reconnected', { paging: { olderHistoryGeneration: 1 } })
      await settle()
      await advance('recovered', {
        ...recorded([...shown.journalItems!, ...starts(110, 113)]),
        readCurrent: true
      })
      // A fold keeps its old number for 1500 ms, so a wrong one shows only later.
      await hold(1700)
      const twoStarts = [start(201, 'same'), start(202, 'same')]
      await advance('visit', {
        ...recorded(twoStarts),
        readCurrent: false,
        paging: { transcriptGeneration: 2 }
      })
      await settle()
      await advance('visit recovered', {
        ...recorded([...twoStarts, start(203, 'same')]),
        readCurrent: true
      })
      await settle()
    }
  }

  return {
    loadEarlier,
    commit: (next: Shown) => {
      committed = next
    },
    stop: () => {
      pending = null
    },
    /** Plays one history and returns every frame it painted, with what it waited for in vain. */
    play: async (
      name: HistoryPlay
    ): Promise<{ frames: HistoryFrame[]; neverCame: string | null }> => {
      await document.fonts.ready
      frames = []
      const stop = watchFrames(
        (element) => readHistoryFrame(element, committed.phase ?? '', requests),
        (frame) => {
          // The empty page before the first step is not part of the play.
          if (frame.phase) {
            frames.push(frame)
          }
        }
      )
      try {
        await plays[name]()
        return { frames, neverCame: null }
      } catch (error) {
        if (error instanceof NeverCame) {
          return { frames, neverCame: error.message }
        }
        throw error
      } finally {
        stop()
        pending = null
        getSelection()?.removeAllRanges()
      }
    }
  }
}

/** Played through `window.showTurn` and `window.playHistory` (tests/component-fixtures/native-chat-turn-scroll.spec.ts). */
function TurnScroll(): React.JSX.Element {
  const [shown, setShown] = useState<Shown>({ messages: [], isWorking: false })
  const [history] = useState(() => createHistory(setShown))
  const { messages, isWorking, readCurrent = true, sheetAgentId, paging, journalItems } = shown
  const [startedAt] = useState(() => Date.now())
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  useLayoutEffect(() => history.commit(shown), [history, shown])
  useLayoutEffect(() => history.stop, [history])
  return (
    <div
      ref={() => {
        Object.assign(window, { showTurn: setShown, watchFrames, playHistory: history.play })
      }}
      data-loading={paging?.loadingEarlier}
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex h-[480px] flex-col`}
      style={nativeChatAppearanceStyle({ theme })}
    >
      <NativeChatMessageList
        session={{
          agent: 'claude',
          sessionId: 'turn-scroll',
          status: 'ready',
          readPhase: 'ready',
          readCurrent,
          hasMore: false,
          loadingEarlier: false,
          olderHistoryGeneration: 0,
          ...paging,
          loadEarlier: history.loadEarlier,
          messages
        }}
        journalItems={journalItems}
        subagentView={
          sheetAgentId === undefined
            ? undefined
            : {
                agentId: sheetAgentId,
                open: () => {},
                sheet: { titleId: 'turn-scroll-sheet', showWaiting: () => {} }
              }
        }
        isWorking={isWorking}
        workingStartedAt={startedAt}
        expandSignal={false}
      />
    </div>
  )
}

const BOT_CHAT = {
  target: { kind: 'local' as const },
  sessionId: 'turn-scroll',
  worktreeId: folderWorkspaceKey(fixtureCos.folderWorkspaceId)
}

export const turn = defineFixture({ width: 560, render: () => <TurnScroll /> })

export const botTurn = defineFixture({
  width: 560,
  setup: () => stubBots([fixtureCos]),
  render: () => (
    <NativeChatVisualOwnerContext value={BOT_CHAT}>
      <TurnScroll />
    </NativeChatVisualOwnerContext>
  )
})
