import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import {
  botItemQuestionShape,
  type BotItemAsk
} from '../../../../../shared/bots/items/bot-item-ask'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'
import { NativeChatComposer } from '../composer/NativeChatComposer'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'
import { NativeChatMessageList } from '../NativeChatMessageList'
import { NativeChatDock, NativeChatDockTranscript } from '../pane/dock/NativeChatDock'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import { NativeChatToolRunWindowProvider } from '../tools/runs/native-chat-tool-run-window-context'
import { useNativeChatFind } from '../viewport/find/use-native-chat-find'
import { NativeChatBotAsks } from './NativeChatBotAsks'

const bot: Bot = {
  id: 'pip',
  name: 'Pip',
  hostId: 'local',
  folder: 'pip',
  folderWorkspaceId: 'fw-pip',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'pip-home',
  createdAt: 0,
  updatedAt: 0
}
const SESSION = 'pip-home'
const WORKSPACE_ID = folderWorkspaceKey(bot.folderWorkspaceId)
const T0 = Date.parse('2026-11-26T09:00:00Z')
const OWNER = { target: { kind: 'local' as const }, sessionId: SESSION, worktreeId: WORKSPACE_ID }
const CHAT = { sessionId: SESSION, target: OWNER.target }
// The composer is the pane's last text field.
const focusComposer = (): void =>
  [...document.querySelectorAll<HTMLElement>('textarea, [contenteditable="true"]')].at(-1)?.focus()

type Asked = { item: BotItem; events: BotItemEvent[] }

function asked(number: number, title: string, ask: BotItemAsk): Asked {
  const eventId = `e${number * 10}`
  const text = ask.questions.map((question) => question.prompt).join('\n')
  return {
    item: makeTestBotItem(number, {
      title,
      status: 'needs_you',
      owner: { botId: bot.id, name: bot.name },
      chat: { id: SESSION, kind: 'home', title: 'Home Chat' },
      question: { eventId, text, decisions: botItemQuestionShape({ ask }).decisions },
      lastEventId: eventId,
      othersLastEventId: eventId
    }),
    events: [
      {
        id: eventId,
        kind: 'commented',
        actor: { kind: 'bot', botId: bot.id, chatId: SESSION },
        data: { text, ask },
        at: T0
      }
    ]
  }
}

// Its own number with a context: reads are cached by item across the fixtures one page renders.
const EXPORT = (context?: string, title = 'Export default'): Asked =>
  asked(context ? 11 : 7, title, {
    ...(context ? { context } : {}),
    questions: [
      {
        prompt: 'CSV or JSON for the export default?',
        options: [{ label: 'CSV' }, { label: 'JSON' }, { label: 'Ask each time' }],
        recommended: 0
      }
    ]
  })
const MERGE = (): Asked =>
  asked(8, 'Merge timing', {
    questions: [
      {
        prompt: 'Merge the release branch now, or after the 4 PM train?',
        options: [{ label: 'Now' }, { label: 'After the train' }]
      }
    ]
  })
const NOTES = (): Asked =>
  asked(9, 'Release notes', {
    questions: [
      {
        prompt: 'Which sections go in the release notes?',
        options: [{ label: 'Fixes' }, { label: 'New features' }, { label: 'Known issues' }],
        multi: true
      },
      { prompt: 'Who signs them off?', options: [{ label: 'You' }, { label: 'The docs bot' }] }
    ]
  })
const OPEN = (): Asked =>
  asked(10, 'Launch blurb', {
    questions: [{ prompt: 'What should the launch blurb lead with?', options: [] }]
  })

// Seeded host: the bot's items, and an owner comment that answers one moves it out of Needs you.
function stubHost(seeded: Asked[], pinned: boolean): void {
  stubBots([bot], undefined, { results: { 'pairedServerAsks.list': { cards: [] } } })
  window.localStorage.clear()
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, nativeChatPinBotQuestions: pinned } } : state
  )
  const items = new Map(seeded.map((entry) => [entry.item.uid, entry]))
  let eventNumber = 1000
  const runtime = window.api.runtime
  const fallback = runtime.call
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: async (request: Parameters<typeof fallback>[0]) => {
      const params: { item?: string; text?: string; after?: string } = Object(request.params)
      const entry = items.get(params.item ?? '')
      if (request.method === 'bots.items.owner.list') {
        const list = [...items.values()].map(({ item }) => item)
        return { ok: true, result: { items: list, counts: {}, seenEventId: 'e0' } }
      }
      if (request.method === 'bots.items.owner.show' && entry) {
        const from = entry.events.findIndex((event) => event.id === params.after)
        return {
          ok: true,
          result: { item: entry.item, events: entry.events.slice(from + 1) }
        }
      }
      if (request.method === 'bots.items.owner.comment' && entry) {
        const eventId = `e${(eventNumber += 1)}`
        entry.events = [
          ...entry.events,
          {
            id: eventId,
            kind: 'commented',
            actor: { kind: 'owner' },
            data: { text: params.text },
            at: T0
          }
        ]
        entry.item = { ...entry.item, status: 'working', question: null, lastEventId: eventId }
        window.setTimeout(() => emitBotsChangedWindowEvent('local'), 50)
        return { ok: true, result: { eventId } }
      }
      return fallback(request)
    }
  })
}

let clock = 0
function say(role: NativeChatMessage['role'], text: string): NativeChatMessage {
  clock += 1
  return {
    id: `row-${clock}`,
    role,
    source: 'transcript',
    timestamp: T0 + clock * 30_000,
    blocks: [{ type: 'text', text }]
  }
}

const ASK_NOTE: NativeChatMessage['botItemNote'] = {
  noteId: 'ask',
  by: 'bot',
  entries: [
    {
      uid: 'uid-7',
      number: 7,
      title: 'Export default',
      status: 'needs_you',
      event: 'commented',
      text: 'CSV or JSON for the export default?',
      question: { id: 'e70', text: 'CSV or JSON for the export default?' }
    }
  ]
}

const AFTER_THE_ASK = [
  [
    'While that waits, how is the nightly build?',
    'Green. All 412 checks passed on the head that went out at 06:00, and the installers for macOS, Windows and Linux uploaded.'
  ],
  [
    'And the calendar sync bug?',
    'Reproduced. A recurring event that crosses a daylight saving change is shifted by an hour on the second occurrence. I have a fix with a test, waiting for review.'
  ],
  [
    'Anything new from support?',
    'Two reports overnight, both about the same sign-in prompt. I replied to each and linked them to the open item.'
  ],
  [
    'Good. Draft the changelog line for the sync fix.',
    'Recurring calendar events no longer shift by an hour after a daylight saving change.'
  ]
] as const

// The question early on, then enough conversation to scroll it out of view.
function messages(): NativeChatMessage[] {
  clock = 0
  return [
    say('user', 'Keep an eye on the release today?'),
    say('assistant', 'On it. I will only pull you in when something needs you.'),
    { ...say('system', ''), blocks: [], botItemNote: ASK_NOTE },
    ...AFTER_THE_ASK.flatMap(([question, answer]) => [
      say('user', question),
      say('assistant', answer)
    ])
  ]
}

const transport: NativeChatStructuredComposerTransport = {
  capturePresentation: () => () => true,
  send: () => true,
  dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
  optionsSurface: {
    getSnapshot: () => [],
    setOption: async () => ({ snapshot: [] }),
    invokeAction: async () => ({ snapshot: [] }),
    subscribe: () => () => {}
  },
  optionSnapshot: [],
  onError: () => {},
  runtime: 'local',
  sessionId: SESSION,
  worktreeId: WORKSPACE_ID,
  runtimeEnvironmentId: null
}

function BotChat(): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const find = useNativeChatFind(true, root, useRef(null), useRef(null))
  const session: NativeChatLiveSession = {
    agent: 'claude',
    sessionId: SESSION,
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages: messages()
  }
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <NativeChatVisualOwnerContext.Provider value={OWNER}>
      <NativeChatToolRunWindowProvider find={find} isVisible>
        <div
          ref={root}
          data-native-chat-root="true"
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} relative flex flex-col`}
          // A desktop chat's usual height: the dock gives a pinned question what the transcript can spare.
          style={{ ...nativeChatAppearanceStyle({ theme }), height: 800 }}
        >
          <NativeChatDockTranscript>
            <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
          </NativeChatDockTranscript>
          <NativeChatDock>
            <NativeChatBotAsks bot={bot} chat={CHAT} focusComposer={focusComposer} />
            <NativeChatComposer
              terminalTabId={SESSION}
              paneKey={SESSION}
              draftScopeKey={structuredAgentSessionDraftScopeKey(SESSION)}
              targetPtyId={null}
              agent="claude"
              structuredTransport={transport}
            />
          </NativeChatDock>
        </div>
      </NativeChatToolRunWindowProvider>
    </NativeChatVisualOwnerContext.Provider>
  )
}

function pane(seeded: () => Asked[], { pinned = true, width = 720 } = {}) {
  return defineFixture({
    width,
    store: { workspaceSessionReady: true, activeWorktreeId: WORKSPACE_ID },
    setup: () => stubHost(seeded(), pinned),
    render: () => <BotChat />
  })
}

export const off = pane(() => [EXPORT()], { pinned: false })
export const one = pane(() => [EXPORT()])
export const withContext = pane(() => [
  EXPORT(
    'The export dialog has no default yet. Support gets **two reports a week** from people who picked the wrong format, mostly spreadsheet users who got JSON. Whatever we pick can still be changed per export, and the choice is remembered on this device.',
    'Pick the default format for scheduled and manual exports before the release'
  )
])
export const several = pane(() => [EXPORT(), MERGE(), NOTES()])
export const severalLines = pane(() => [NOTES()])
export const noReplies = pane(() => [OPEN()])
export const narrow = pane(() => [EXPORT(), MERGE()], { width: 360 })
