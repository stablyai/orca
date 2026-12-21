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
  'Draft release notes for the bots page'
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

// Inherited history ends after `at` prompts; the fork's own prompts follow the divider.
function forkedChat(count: number, at: number): NativeChatMessage[] {
  const rows = chat(count)
  rows.splice(at * 2, 0, {
    id: 'forked-from',
    role: 'system',
    source: 'transcript',
    timestamp: STARTED_AT + at * 7 * 60_000 - 1,
    blocks: [
      {
        type: 'text',
        text: 'Forked from Rail polish',
        presentation: 'forked-from',
        forkedFrom: { sessionId: 'source' }
      }
    ]
  })
  return rows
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

async function hoverRail(frame: HTMLElement): Promise<void> {
  // Let the window measure and the rail mount before the pointer arrives.
  await pause(300)
  const ticks = frame.querySelectorAll('[data-native-chat-rail-tick]')
  const rail = ticks[Math.floor(ticks.length / 2)]
  rail?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
  await pause(350)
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
  height = 640,
  composer = false,
  forkAt
}: {
  count: number
  height?: number
  composer?: boolean
  forkAt?: number
}): React.JSX.Element {
  return (
    <div className="flex flex-col" style={{ height }}>
      <NativeChatMessageList
        session={sessionOf(forkAt === undefined ? chat(count) : forkedChat(count, forkAt))}
        isWorking={false}
        expandSignal={false}
      />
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
  interact: async (frame) => {
    await pause(300)
    const tick = frame.querySelectorAll('[data-native-chat-rail-tick]')[5]
    tick?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await pause(300)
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

export const forkedChatRest = defineFixture({
  width: 760,
  render: () => <Chat count={12} forkAt={8} />,
  interact: async () => {
    await pause(300)
  }
})

export const forkedChatPreview = defineFixture({
  width: 760,
  render: () => <Chat count={12} forkAt={8} />,
  interact: async (frame) => {
    await pause(300)
    const tick = frame.querySelectorAll('[data-native-chat-rail-tick]')[8]
    tick?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await pause(300)
  }
})
