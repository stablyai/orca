// A bot's Home Chat with background updates folding, item bookkeeping left out and two Needs you cards,
// on a stubbed item host so Reply, the chip and a quick reply round-trip. "Burst" adds twelve updates
// 250 ms apart; "Ask" adds a question. Names and items are made up.
import { useEffect, useRef, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import type { BotItemNoteEntry } from '../../../../../shared/bots/bot-item-note'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { NativeChatMessageList } from '../NativeChatMessageList'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { NativeChatItemAnswerScopeProvider } from './native-chat-item-answer-scope'
import { useNativeChatItemAnswerChip } from './NativeChatItemAnswerChip'
import { useNativeChatItemAnswerTarget } from './native-chat-item-answer-target'
import { sendNativeChatItemAnswer } from './native-chat-item-answer-send'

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
const WORKSPACE_ID = folderWorkspaceKey(bot.folderWorkspaceId)
const SESSION = 'pip-home'
const owner = { target: { kind: 'local' as const }, sessionId: SESSION, worktreeId: WORKSPACE_ID }
const T0 = Date.parse('2026-11-26T09:00:00Z')

let clock = 0
const at = (): number => T0 + (clock += 1) * 30_000

function say(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return { id, role, source: 'transcript', timestamp: at(), blocks: [{ type: 'text', text }] }
}

function update(id: string, sender: string, text: string): NativeChatMessage {
  return {
    ...say(id, 'user', text),
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: `term_${sender}`, terminalHandle: null, orcaSessionId: null },
          name: sender,
          relation: 'none',
          agent: 'claude'
        }
      ],
      orchestration: null
    }
  }
}

function note(id: string, by: 'bot' | 'owner', entries: BotItemNoteEntry[]): NativeChatMessage {
  return { ...say(id, 'system', ''), blocks: [], botItemNote: { noteId: id, by, entries } }
}

const EXPORT = { uid: 'item-7', number: 7, title: 'Export default' }
const MERGE = { uid: 'item-8', number: 8, title: 'Merge timing' }

function askNote(id: string, item: typeof EXPORT, question: string): NativeChatMessage {
  return note(id, 'bot', [
    { ...item, status: 'working', event: 'commented', text: question },
    { ...item, status: 'needs_you', event: 'status', from: 'working', to: 'needs_you' }
  ])
}

const UPDATES = [
  ['Quill', 'Copy pass done for the checklist'],
  ['Harbor', 'Review clean on head 7c1e'],
  ['Relay', 'Sync job retried, green'],
  ['Quill', 'Re: icon sizes for the pill'],
  ['Harbor', 'One more test on export, please'],
  ['Relay', 'Calendar sync repro attached']
] as const

function initialMessages(): NativeChatMessage[] {
  clock = 0
  return [
    say('you-1', 'user', 'Keep an eye on the release today?'),
    say(
      'pip-1',
      'assistant',
      'On it. I will keep the release items moving and only pull you in when something needs you.'
    ),
    ...UPDATES.slice(0, 3).map(([sender, text], index) => update(`u-${index}`, sender, text)),
    // Item bookkeeping: left to the item page.
    note('n-1', 'bot', [
      { ...EXPORT, status: 'working', event: 'commented', text: 'Looked into it.' }
    ]),
    ...UPDATES.slice(3).map(([sender, text], index) => update(`u-${index + 3}`, sender, text)),
    askNote('ask-1', EXPORT, 'CSV or JSON for the export default?'),
    note('n-2', 'owner', [
      { ...MERGE, status: 'planned', event: 'status', from: 'working', to: 'planned' }
    ]),
    update('u-6', 'Harbor', 'Item 241: tests pass on head 9a2f'),
    update('u-7', 'Relay', 'Nightly build is green')
  ]
}

// The item host the cards read and answer on.
type Kept = { item: BotItem; events: BotItemEvent[] }
const kept = new Map<string, Kept>()

function keptItem(base: typeof EXPORT, question: string, options: string[]): Kept {
  const ask = { questions: [{ prompt: question, options: options.map((label) => ({ label })) }] }
  return {
    item: {
      ...base,
      owner: { botId: bot.id, name: bot.name },
      description: null,
      doneMeans: null,
      status: 'needs_you',
      chat: { id: SESSION, kind: 'home', title: null },
      madeBy: null,
      question: { eventId: 'e2', text: question },
      closeNote: null,
      wait: null,
      links: [],
      version: 2,
      lastEventId: 'e2',
      othersLastEventId: 'e2',
      snoozedUntil: null,
      lastActivityAt: T0,
      createdAt: T0,
      updatedAt: T0,
      closedAt: null
    },
    events: [
      {
        id: 'e2',
        kind: 'commented',
        actor: { kind: 'bot', botId: bot.id, chatId: SESSION },
        data: { text: question, ask },
        at: T0
      }
    ]
  }
}

function resetItems(): void {
  kept.set(EXPORT.uid, keptItem(EXPORT, 'CSV or JSON for the export default?', ['CSV', 'JSON']))
  kept.set(MERGE.uid, keptItem(MERGE, 'Merge PR #4712 now, or after the 4 PM release train?', []))
}

function answer(uid: string, text: string): string {
  const entry = kept.get(uid)!
  const id = `e${entry.events.length + 2}`
  entry.events = [
    ...entry.events,
    {
      id,
      kind: 'commented',
      actor: { kind: 'owner' },
      data: { text, answers: 'e2' },
      at: Date.now()
    }
  ]
  entry.item = { ...entry.item, status: 'working', question: null, lastEventId: id }
  return id
}

function textParam(params: unknown, key: string): string | undefined {
  if (typeof params !== 'object' || params === null) {
    return undefined
  }
  const value: unknown = Reflect.get(params, key)
  return typeof value === 'string' ? value : undefined
}

function setup(): void {
  publishBots([bot], { threadReplies: false, webhooks: false })
  resetItems()
  const call = window.api.runtime.call
  window.api.runtime.call = async (request) => {
    const params = {
      item: textParam(request.params, 'item'),
      text: textParam(request.params, 'text'),
      after: textParam(request.params, 'after')
    }
    const reply = (result: unknown) => ({
      id: 'fixture',
      ok: true as const,
      _meta: { runtimeId: 'fixture' },
      result
    })
    if (request.method === 'bots.list') {
      return reply({ bots: [bot], threadReplies: false, webhooks: false })
    }
    if (request.method === 'bots.items.owner.show' && params.item) {
      const entry = kept.get(params.item)!
      const after = params.after ? Number(params.after.slice(1)) : -1
      return reply({
        item: entry.item,
        events: entry.events.filter((event) => Number(event.id.slice(1)) > after),
        earlierCursor: null,
        nextCursor: null
      })
    }
    if (request.method === 'bots.items.owner.comment' && params.item && params.text) {
      return reply({ eventId: answer(params.item, params.text) })
    }
    return call(request)
  }
}

/** Stands in for the composer: the Reply chip and a box whose Send answers the bound question. */
function FixtureComposer({ onSend }: { onSend: (text: string) => void }): React.JSX.Element {
  const scope = structuredAgentSessionDraftScopeKey(SESSION)
  const transport = { sessionId: SESSION, worktreeId: WORKSPACE_ID }
  const chip = useNativeChatItemAnswerChip(scope, transport, undefined)
  const target = useNativeChatItemAnswerTarget(scope)
  const [text, setText] = useState('')
  return (
    <div
      data-native-chat-composer-scope={scope}
      className="mx-3 mb-3 rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5"
    >
      {chip.chip}
      <div className="flex items-center gap-2">
        <input
          aria-label="Message"
          contentEditable={false}
          value={text}
          placeholder={chip.placeholder ?? 'Ask anything…'}
          onChange={(event) => setText(event.target.value)}
          className="min-w-0 flex-1 bg-transparent px-2 py-1 text-sm outline-none"
        />
        <button
          type="button"
          className="rounded-md border border-border px-2 py-0.5 text-xs"
          onClick={() => {
            const words = text.trim()
            if (!words) {
              return
            }
            if (target) {
              void sendNativeChatItemAnswer(scope, target, words, () => {}).then((landed) => {
                if (landed) {
                  setText('')
                }
              })
              return
            }
            onSend(words)
            setText('')
          }}
        >
          Send
        </button>
      </div>
    </div>
  )
}

function BotHomeQuiet({ height }: { height: number }): React.JSX.Element {
  const [messages, setMessages] = useState(initialMessages)
  const burst = useRef<ReturnType<typeof setInterval> | null>(null)
  const stopBurst = (): void => {
    if (burst.current !== null) {
      clearInterval(burst.current)
      burst.current = null
    }
  }
  useEffect(() => stopBurst, [])
  const session: NativeChatLiveSession = {
    agent: 'claude',
    sessionId: SESSION,
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages
  }
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <NativeChatItemAnswerScopeProvider sessionId={SESSION}>
        <div
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex flex-col`}
          style={nativeChatAppearanceStyle({ theme })}
        >
          <div className="flex flex-col" style={{ height }}>
            <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
            <FixtureComposer
              onSend={(text) =>
                setMessages((rows) => [...rows, say(`you-${rows.length}`, 'user', text)])
              }
            />
          </div>
          <div className="flex gap-2 border-t border-border p-2 text-xs" data-fixture-controls="">
            <button
              type="button"
              data-fixture-burst=""
              className="rounded-md border border-border px-2 py-0.5"
              onClick={() => {
                stopBurst()
                let sent = 0
                burst.current = setInterval(() => {
                  const [sender, text] = UPDATES[sent % UPDATES.length]!
                  setMessages((rows) => [
                    ...rows,
                    update(`b-${rows.length}`, sender, `${text} (${sent + 1})`)
                  ])
                  sent += 1
                  if (sent >= 12) {
                    stopBurst()
                  }
                }, 250)
              }}
            >
              Burst
            </button>
            <button
              type="button"
              data-fixture-ask=""
              className="rounded-md border border-border px-2 py-0.5"
              onClick={() =>
                setMessages((rows) => [
                  ...rows,
                  askNote(
                    `ask-${rows.length}`,
                    MERGE,
                    'Merge PR #4712 now, or after the 4 PM release train?'
                  )
                ])
              }
            >
              Ask
            </button>
          </div>
        </div>
      </NativeChatItemAnswerScopeProvider>
    </NativeChatVisualOwnerContext.Provider>
  )
}

const STORE = { workspaceSessionReady: true, activeWorktreeId: WORKSPACE_ID }

export const narrow = defineFixture({
  width: 360,
  store: STORE,
  setup,
  render: () => <BotHomeQuiet height={560} />
})

export const wide = defineFixture({
  width: 720,
  store: STORE,
  setup,
  render: () => <BotHomeQuiet height={560} />
})
