import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'

const STARTED_AT = Date.UTC(2026, 10, 20, 15, 0)
const PROMPTS = [
  'Make the rail calmer when the chat is long',
  'Why does the sidebar flicker on resize?',
  'Add a test for the parser round trip',
  'Rename the worker dock to something clearer',
  'Check the build on Windows before lunch',
  'Can you explain how paging older history works in the transcript window and where the rail fits?',
  'Fix the typo in the settings page',
  'Draft the release notes for Friday'
]

function chat(count: number): NativeChatMessage[] {
  const rows: NativeChatMessage[] = []
  for (let index = 0; index < count; index += 1) {
    const at = STARTED_AT + index * 7 * 60_000
    rows.push(
      {
        id: `u${index}`,
        role: 'user',
        source: 'transcript',
        timestamp: at,
        blocks: [{ type: 'text', text: `${PROMPTS[index % PROMPTS.length]} (${index + 1})` }]
      },
      {
        id: `a${index}`,
        role: 'assistant',
        source: 'transcript',
        timestamp: at + 60_000,
        blocks: [{ type: 'text', text: 'Done. The change is in and the checks pass.' }]
      }
    )
  }
  return rows
}

/** A daily chat: a person's message after every six automation runs. */
function chatWithRuns(count: number): NativeChatMessage[] {
  return chat(count).map((row, index) => {
    const turn = Math.floor(index / 2)
    if (row.role !== 'user' || turn % 7 === 0) {
      return row
    }
    const name = turn % 2 === 0 ? 'Morning inbox check' : 'Build status'
    return {
      ...row,
      automationRun: {
        runId: `run-${turn}`,
        automation: {
          id: name,
          name,
          enabled: true,
          nextRunAt: STARTED_AT,
          updatedAt: STARTED_AT,
          dtstart: STARTED_AT,
          rrule: 'FREQ=DAILY',
          workspaceId: null
        },
        trigger: 'scheduled',
        instructionsLength: 0
      }
    }
  })
}

function sessionOf(rows: NativeChatMessage[]): NativeChatLiveSession {
  return {
    messages: rows,
    agent: 'claude',
    sessionId: 'fixture',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function railTicks(frame: HTMLElement): Promise<Element[]> {
  // Let the window measure and the rail mount before the pointer arrives.
  await pause(300)
  return Array.from(frame.querySelectorAll('[data-native-chat-rail-tick]'))
}

function pointer(tick: Element | undefined, type: 'pointermove' | 'pointerout'): void {
  if (!tick) {
    throw new Error('Rail tick did not render')
  }
  tick.dispatchEvent(
    new PointerEvent(type, { bubbles: true, pointerType: 'mouse', relatedTarget: document.body })
  )
}

function expectPreview(frame: HTMLElement, open: boolean, when: string): void {
  const shown = frame.querySelector('[data-native-chat-rail-preview]:not([inert])') !== null
  if (shown !== open) {
    throw new Error(`Rail preview is ${shown ? 'open' : 'closed'} ${when}`)
  }
}

async function hoverRail(frame: HTMLElement, index?: number): Promise<void> {
  const ticks = await railTicks(frame)
  pointer(ticks[index ?? Math.floor(ticks.length / 2)], 'pointermove')
  await pause(700)
  expectPreview(frame, true, 'after resting on a tick')
}

async function openSearch(frame: HTMLElement): Promise<void> {
  await hoverRail(frame)
  frame.querySelector<HTMLButtonElement>('[data-native-chat-rail-search]')?.click()
  await pause(150)
}

async function filterFor(frame: HTMLElement, query: string): Promise<void> {
  await openSearch(frame)
  const input = frame.querySelector<HTMLInputElement>('[data-native-chat-rail-panel] input')
  if (!input) {
    return
  }
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await pause(150)
}

function Chat({
  count,
  rows = chat(count),
  height = 640,
  composer = false
}: {
  count: number
  rows?: NativeChatMessage[]
  height?: number
  composer?: boolean
}): React.JSX.Element {
  return (
    <div className="flex flex-col" style={{ height }}>
      <NativeChatMessageList session={sessionOf(rows)} isWorking={false} expandSignal={false} />
      {composer ? (
        <div className="relative h-24 shrink-0 border-t border-border bg-background p-3 text-sm text-muted-foreground">
          Ask anything
        </div>
      ) : null}
    </div>
  )
}

export const longChatPreview = defineFixture({
  width: 760,
  render: () => <Chat count={180} />,
  interact: hoverRail
})

export const automationRunsPreview = defineFixture({
  width: 760,
  render: () => <Chat count={43} rows={chatWithRuns(43)} />,
  interact: hoverRail
})

export const longChatListOpen = defineFixture({
  width: 760,
  render: () => <Chat count={180} />,
  interact: openSearch
})

export const longChatFiltering = defineFixture({
  width: 760,
  render: () => <Chat count={180} />,
  interact: (frame) => filterFor(frame, 'rail')
})

// The match sits far into a long prompt, so the row starts at it.
export const longChatStartAtMatch = defineFixture({
  width: 760,
  render: () => <Chat count={180} />,
  interact: (frame) => filterFor(frame, 'transcript window')
})

export const longChatNoMatch = defineFixture({
  width: 760,
  render: () => <Chat count={180} />,
  interact: (frame) => filterFor(frame, 'kubernetes')
})

export const shortChatRest = defineFixture({
  width: 760,
  render: () => <Chat count={12} />,
  interact: async () => {
    await pause(300)
  }
})

export const shortChatPreview = defineFixture({
  width: 760,
  render: () => <Chat count={12} />,
  interact: (frame) => hoverRail(frame, 5)
})

export const shortChatBriefCrossing = defineFixture({
  width: 760,
  render: () => <Chat count={12} />,
  interact: async (frame) => {
    const ticks = await railTicks(frame)
    pointer(ticks[5], 'pointermove')
    await pause(150)
    expectPreview(frame, false, 'while crossing')
    pointer(ticks[5], 'pointerout')
    await pause(500)
    expectPreview(frame, false, 'after leaving')
  }
})

export const shortChatTickChange = defineFixture({
  width: 760,
  render: () => <Chat count={12} />,
  interact: async (frame) => {
    const ticks = await railTicks(frame)
    pointer(ticks[5], 'pointermove')
    await pause(200)
    pointer(ticks[6], 'pointermove')
    await pause(200)
    expectPreview(frame, false, 'before resting on one tick')
    await pause(500)
    expectPreview(frame, true, 'after resting on the second tick')
  }
})

// Just over the rail's minimum pane width.
export const narrowPaneListOpen = defineFixture({
  width: 580,
  render: () => <Chat count={180} height={420} />,
  interact: openSearch
})

// A 140px list above the composer: the rail must stay inside the list.
export const shortPaneLongChat = defineFixture({
  width: 760,
  render: () => <Chat count={64} height={236} composer />,
  interact: async () => {
    await pause(300)
  }
})

// Search still fits above the composer in a short pane.
export const shortPaneListOpen = defineFixture({
  width: 760,
  render: () => <Chat count={12} height={236} composer />,
  interact: openSearch
})
