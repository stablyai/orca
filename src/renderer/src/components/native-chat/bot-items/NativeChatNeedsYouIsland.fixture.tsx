import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'
import { NativeChatMessageList } from '../NativeChatMessageList'

const WORKSPACE_ID = folderWorkspaceKey(fixtureCos.folderWorkspaceId)
const SESSION = 'chat-cos'
const START = Date.parse('2026-12-04T09:00:00Z')
const owner = { target: { kind: 'local' as const }, sessionId: SESSION, worktreeId: WORKSPACE_ID }

function say(index: number, role: 'user' | 'assistant', text: string): NativeChatMessage {
  return {
    id: `m-${index}`,
    role,
    source: 'transcript',
    timestamp: START + index * 30_000,
    blocks: [{ type: 'text', text }]
  }
}

function talk(from: number, turns: number): NativeChatMessage[] {
  return Array.from({ length: turns }, (_, turn) => [
    say(from + turn * 2, 'user', 'How does the spacing compare with the diffs?'),
    say(
      from + turn * 2 + 1,
      'assistant',
      'Desktop code spacing now matches diffs. Mobile and the surrounding chat styles stay unchanged, and the preview was checked at three widths.'
    )
  ]).flat()
}

const QUESTIONS = [
  'May I merge PR #4712 for roomier desktop chat code blocks?',
  'Publish the preview?',
  'Use the smaller font on mobile?',
  'Drop the old settings page, or keep it until the next release for people who still link to it?',
  'Rename the sidebar label?'
]
const questionOf = (number: number): string => QUESTIONS[(number - 1) % QUESTIONS.length]!

/** A note in which the bot asks each of these items' questions. */
function ask(index: number, numbers: number[]): NativeChatMessage {
  const id = `ask-${index}`
  return {
    ...say(index, 'assistant', ''),
    id,
    role: 'system',
    blocks: [],
    botItemNote: {
      noteId: id,
      by: 'bot',
      entries: numbers.map((number) => ({
        uid: `item-${number}`,
        number,
        title: 'Code blocks',
        status: 'needs_you',
        event: 'commented',
        text: questionOf(number),
        question: { id: `e${number}`, text: questionOf(number) }
      }))
    }
  }
}

function hostItem(number: number, waiting: boolean, askedAt: number) {
  return {
    uid: `item-${number}`,
    number,
    title: 'Code blocks',
    status: waiting ? 'needs_you' : 'working',
    chat: { id: SESSION, kind: 'chat', title: null },
    question: waiting ? { eventId: `e${number}`, text: questionOf(number) } : null,
    snoozedUntil: null,
    lastEventId: `e${number}`,
    lastActivityAt: askedAt
  }
}

/** The host's items: those `waiting`, asked in the loaded chat unless `older`. */
const setup =
  (waiting: number[], older: number[] = []) =>
  (): void => {
    stubBots([fixtureCos])
    const open = [...waiting, ...older].map((number) =>
      hostItem(number, true, older.includes(number) ? START - 3_600_000 : START + 600_000)
    )
    const runtime: unknown = window.api.runtime
    if (!runtime || typeof runtime !== 'object' || !('call' in runtime)) {
      return
    }
    const base = runtime.call
    Reflect.set(
      runtime,
      'call',
      async (request: { method: string; params?: { item?: string } }) => {
        if (request.method === 'bots.items.owner.list') {
          return { ok: true, result: { items: open, counts: {}, seenEventId: null } }
        }
        if (request.method === 'bots.items.owner.show') {
          const number = Number(request.params?.item?.split('-')[1])
          const item = open.find(({ uid }) => uid === request.params?.item)
          return { ok: true, result: { item: item ?? hostItem(number, false, START), events: [] } }
        }
        return typeof base === 'function' ? base(request) : undefined
      }
    )
  }

const asked = ask(50, [1])
/** Each asked in turn, with talk between, the first one oldest. */
const spread = (numbers: number[]): NativeChatMessage[] =>
  numbers.flatMap((number, turn) => [...talk(turn * 10, 3), ask(turn * 10 + 8, [number])])

function Chat({
  messages,
  hasMore = false
}: {
  messages: NativeChatMessage[]
  hasMore?: boolean
}): React.JSX.Element {
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <div
        className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} relative flex flex-col`}
        style={{ ...nativeChatAppearanceStyle({ theme }), height: 420 }}
      >
        <NativeChatMessageList
          session={{
            agent: 'claude',
            sessionId: SESSION,
            status: 'ready',
            readPhase: 'ready',
            hasMore,
            loadingEarlier: false,
            olderHistoryGeneration: 0,
            loadEarlier: async () => 'applied',
            messages
          }}
          isWorking={false}
          expandSignal={false}
        />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

const one = (after: number): React.JSX.Element => (
  <Chat messages={[...talk(0, 12), asked, ...talk(60, after)]} />
)
const several = (numbers: number[], hasMore = false): React.JSX.Element => (
  <Chat messages={[...spread(numbers), ...talk(numbers.length * 10, 5)]} hasMore={hasMore} />
)
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Scrolls as a reader does, by the wheel. */
const scrollBy = (px: number) => async (frame: HTMLElement) => {
  await wait(300)
  const scroller = frame.querySelector<HTMLElement>('[data-native-chat-scroll]')!
  for (let moved = 0; moved < Math.abs(px); moved += 100) {
    const deltaY = Math.sign(px) * 100
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true }))
    scroller.scrollTop += deltaY
    await wait(16)
  }
  await wait(400)
}

const island = (frame: HTMLElement): HTMLElement =>
  frame.querySelector<HTMLElement>('[data-native-chat-needs-you-island]')!

async function openList(frame: HTMLElement): Promise<void> {
  await wait(500)
  island(frame).dispatchEvent(
    new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true })
  )
  await wait(400)
}

const store = { workspaceSessionReady: true, activeWorktreeId: WORKSPACE_ID }
const open = { store, setup: setup([1]), width: 720 }
const settled = (): Promise<void> => wait(500)

export const above = defineFixture({ ...open, interact: settled, render: () => one(5) })
export const besideJump = defineFixture({
  ...open,
  interact: scrollBy(-300),
  render: () => one(9)
})
export const below = defineFixture({ ...open, interact: scrollBy(-2400), render: () => one(5) })
export const narrow = defineFixture({
  ...open,
  width: 360,
  interact: scrollBy(-200),
  render: () => one(9)
})
export const onScreen = defineFixture({ ...open, interact: settled, render: () => one(1) })
export const jumped = defineFixture({
  ...open,
  interact: async (frame) => {
    await wait(500)
    island(frame).click()
    await wait(500)
  },
  render: () => one(5)
})
export const answered = defineFixture({
  ...open,
  setup: setup([]),
  interact: settled,
  render: () => one(5)
})

const five = [5, 4, 3, 2, 1]
const many = Array.from({ length: 12 }, (_, index) => 12 - index)
export const severalClosed = defineFixture({
  ...open,
  setup: setup(five),
  interact: settled,
  render: () => several(five)
})
export const severalOpen = defineFixture({
  ...open,
  setup: setup(five),
  interact: openList,
  render: () => several(five)
})
export const severalOpenNarrow = defineFixture({
  ...open,
  width: 320,
  setup: setup(five),
  interact: openList,
  render: () => several(five)
})
export const manyOpen = defineFixture({
  ...open,
  setup: setup(many),
  interact: openList,
  render: () => several(many)
})
/** Two were asked before the history now loaded. */
export const olderOpen = defineFixture({
  ...open,
  setup: setup([1], [28, 29]),
  interact: openList,
  render: () => several([1], true)
})
export const oneMessage = defineFixture({
  ...open,
  setup: setup(many),
  interact: settled,
  render: () => <Chat messages={[...talk(0, 8), ask(50, many), ...talk(60, 5)]} />
})
