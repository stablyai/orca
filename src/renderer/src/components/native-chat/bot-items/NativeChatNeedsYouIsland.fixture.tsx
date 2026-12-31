import { defineFixture } from '@/component-fixtures/component-fixture'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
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
const QUESTION = 'May I merge PR #4712 for roomier desktop chat code blocks?'
const owner = { target: { kind: 'local' as const }, sessionId: SESSION, worktreeId: WORKSPACE_ID }

function say(index: number, role: 'user' | 'assistant', text: string): NativeChatMessage {
  return {
    id: `m-${index}`,
    role,
    source: 'transcript',
    timestamp: Date.parse('2026-12-04T09:00:00Z') + index * 30_000,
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

const ask: NativeChatMessage = {
  ...say(50, 'assistant', ''),
  id: 'ask',
  role: 'system',
  blocks: [],
  botItemNote: {
    noteId: 'ask',
    by: 'bot',
    entries: [
      {
        uid: 'item-7',
        number: 7,
        title: 'Code blocks',
        status: 'needs_you',
        event: 'commented',
        text: QUESTION,
        question: { id: 'e9', text: QUESTION }
      }
    ]
  }
}

const legacyAsk: NativeChatMessage = {
  ...ask,
  botItemNote: {
    noteId: 'legacy',
    by: 'bot',
    entries: [
      {
        uid: 'item-7',
        number: 7,
        title: 'Code blocks',
        status: 'needs_you',
        event: 'status',
        from: 'working',
        to: 'needs_you'
      },
      {
        uid: 'item-7',
        number: 7,
        title: 'Code blocks',
        status: 'needs_you',
        event: 'commented',
        text: QUESTION
      }
    ]
  }
}

const setup =
  (waitingAsk: string | undefined, multiple = false, partial = false) =>
  (): void => {
    const items = waitingAsk
      ? [
          {
            uid: 'item-7',
            status: 'needs_you',
            question: partial ? null : { eventId: waitingAsk, text: QUESTION },
            snoozedUntil: null,
            lastEventId: partial ? 'e11' : waitingAsk
          },
          ...(multiple
            ? [8, 9].map((number) => ({
                uid: `item-${number}`,
                status: 'needs_you',
                question: { eventId: `e${number + 2}`, text: 'Publish the preview?' },
                snoozedUntil: null,
                lastEventId: `e${number + 2}`
              }))
            : [])
        ]
      : []
    stubBots([fixtureCos], undefined, {
      handlers: {
        'bots.items.owner.show': (params) => {
          const uid = params && typeof params === 'object' && 'item' in params ? params.item : null
          const pending = items.find((item) => item.uid === uid)
          const event = uid === 'item-7' ? waitingAsk : pending?.question?.eventId
          return {
            item: pending
              ? { ...pending, waitingAsk: event }
              : { uid, status: 'working', lastEventId: 'e12', question: null },
            events:
              event === 'e9' ? [{ id: 'e9', kind: 'commented', data: { text: QUESTION } }] : []
          }
        }
      },
      results: {
        'bots.items.owner.list': { items, counts: {}, seenEventId: null }
      }
    })
  }

const laterQuestions = Array.from({ length: 25 }, (_, i): NativeChatMessage => ({
  ...ask,
  id: `later-${i}`,
  timestamp: Date.parse('2026-12-04T09:25:00Z') + (i + 1) * 10000,
  botItemNote: {
    noteId: `later-${i}`,
    by: 'bot',
    entries: [
      {
        uid: `item-${8 + i}`,
        number: 8 + i,
        title: `Preview ${i}`,
        status: 'needs_you',
        event: 'commented',
        text: 'Publish the preview?',
        question: { id: `e${10 + i}`, text: 'Publish the preview?' }
      }
    ]
  }
}))

function Chat({
  after = 5,
  longHistory = false,
  legacy = false,
  newestVisible = false
}: {
  after?: number
  longHistory?: boolean
  legacy?: boolean
  newestVisible?: boolean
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
            hasMore: false,
            loadingEarlier: false,
            olderHistoryGeneration: 0,
            loadEarlier: async () => 'applied',
            messages: [
              ...talk(0, 12),
              legacy ? legacyAsk : ask,
              ...(longHistory ? laterQuestions : []),
              ...talk(60, after),
              ...(newestVisible
                ? [{ ...laterQuestions[0]!, timestamp: Date.parse('2026-12-04T10:00:00Z') }]
                : [])
            ]
          }}
          isWorking={false}
          expandSignal={false}
        />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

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

const store = { workspaceSessionReady: true, activeWorktreeId: WORKSPACE_ID }
const open = { store, setup: setup('e9') }

export const above = defineFixture({
  ...open,
  width: 720,
  interact: () => wait(500),
  render: () => <Chat />
})
export const besideJump = defineFixture({
  ...open,
  width: 720,
  interact: scrollBy(-300),
  render: () => <Chat after={9} />
})
export const below = defineFixture({
  ...open,
  width: 720,
  interact: scrollBy(-2400),
  render: () => <Chat />
})
export const narrow = defineFixture({
  ...open,
  width: 360,
  interact: scrollBy(-200),
  render: () => <Chat after={9} />
})
export const onScreen = defineFixture({
  ...open,
  width: 720,
  interact: () => wait(500),
  render: () => <Chat after={1} />
})
export const multiple = defineFixture({
  store,
  setup: setup('e9', true),
  width: 720,
  interact: () => wait(500),
  render: () => <Chat longHistory />
})
export const answered = defineFixture({
  store,
  setup: setup(undefined),
  width: 720,
  interact: () => wait(500),
  render: () => <Chat />
})

export const olderQuestion = defineFixture({
  ...open,
  width: 720,
  interact: () => wait(500),
  render: () => <Chat longHistory />
})

export const partiallyAnswered = defineFixture({
  ...olderQuestion,
  setup: setup('e9', false, true)
})

export const newestOnScreen = defineFixture({
  ...multiple,
  render: () => <Chat newestVisible after={9} />
})

export const legacyPartial = defineFixture({
  ...partiallyAnswered,
  render: () => <Chat legacy longHistory />
})
