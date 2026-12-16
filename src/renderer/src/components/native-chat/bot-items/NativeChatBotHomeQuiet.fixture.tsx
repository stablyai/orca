import { useEffect, useRef, useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureParam, installFixtureTeammates } from '../native-chat-timeline-fixture-data'
import type { Bot } from '../../../../../shared/bot-types'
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
import { NativeChatComposer } from '../composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useBotItemOpenRequest } from '@/components/bots/items/bot-item-open'
import type { NativeChatMessageListHandle } from '../messages/actions/use-native-chat-reveal-latest'
import { NativeChatFindBar } from '../viewport/find/NativeChatFindBar'
import { useNativeChatFind } from '../viewport/find/use-native-chat-find'
import { NativeChatToolRunWindowProvider } from '../tools/runs/native-chat-tool-run-window-context'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'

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

function automationUpdate(): NativeChatMessage {
  const instructions = 'Check the export again.'
  return {
    ...say('export-check-run', 'user', instructions),
    automationRun: {
      runId: 'export-check',
      automation: {
        id: 'export-check',
        name: 'Export check',
        enabled: true,
        nextRunAt: T0,
        updatedAt: T0,
        dtstart: T0,
        rrule: 'FREQ=DAILY',
        workspaceId: WORKSPACE_ID
      },
      trigger: 'scheduled',
      instructionsLength: instructions.length
    }
  }
}

const EXPORT = { uid: 'item-7', number: 7, title: 'Export default' }
const MERGE = { uid: 'item-8', number: 8, title: 'Merge timing' }
const waiting = new Map<string, string>()

function askNote(
  id: string,
  item: typeof EXPORT,
  question: string,
  exact = true
): NativeChatMessage {
  return note(id, 'bot', [
    {
      ...item,
      status: 'working',
      event: 'commented',
      text: question,
      ...(exact ? { question: { id, text: question } } : {})
    },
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
    automationUpdate(),
    ...UPDATES.slice(4).map(([sender, text], index) => update(`u-${index + 4}`, sender, text)),
    askNote('ask-1', EXPORT, 'CSV or JSON for the export default?'),
    askNote(
      'legacy-ask',
      { uid: 'item-9', number: 9, title: 'Release notes' },
      'Review the release notes?',
      false
    ),
    note('n-2', 'owner', [
      { ...MERGE, status: 'planned', event: 'status', from: 'working', to: 'planned' }
    ]),
    update('u-6', 'Harbor', 'Item 241: tests pass on head 9a2f'),
    update('u-7', 'Relay', 'Nightly build is green')
  ]
}

function setup(): void {
  waiting.clear()
  waiting.set(EXPORT.uid, 'ask-1')
  installFixtureTeammates([bot], {
    'bots.items.owner.show': (params) => {
      const uid = fixtureParam(params, 'item')
      return { item: { uid, status: 'needs_you', waitingAsk: waiting.get(uid) }, events: [] }
    }
  })
}

function BotHomeQuiet({ height }: { height: number }): React.JSX.Element {
  const [messages, setMessages] = useState(initialMessages)
  const composer = useRef<NativeChatComposerHandle>(null)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<NativeChatMessageListHandle>(null)
  const find = useNativeChatFind(true, root, composer, list)
  const [opened, setOpened] = useState<string>()
  useBotItemOpenRequest(bot, setOpened)
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    send: (text) => {
      setMessages((rows) => [...rows, say(`you-${rows.length}`, 'user', text)])
      return true
    },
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
      <NativeChatToolRunWindowProvider find={find} isVisible>
        <div
          ref={root}
          onKeyDownCapture={find.onKeyDownCapture}
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} relative flex flex-col`}
          style={nativeChatAppearanceStyle({ theme })}
        >
          <div className="flex flex-col" style={{ height }}>
            <NativeChatMessageList
              ref={list}
              session={session}
              isWorking={false}
              expandSignal={false}
            />
            <NativeChatComposer
              ref={composer}
              terminalTabId={SESSION}
              paneKey={SESSION}
              draftScopeKey={structuredAgentSessionDraftScopeKey(SESSION)}
              targetPtyId={null}
              agent="claude"
              structuredTransport={transport}
            />
          </div>
          {find.isOpen ? <NativeChatFindBar find={find} isVisible /> : null}
          {opened ? <output data-fixture-opened-item="">{opened}</output> : null}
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
              onClick={() => {
                const id = `ask-${messages.length}`
                const message = askNote(
                  id,
                  MERGE,
                  'Merge PR #4712 now, or after the 4 PM release train?'
                )
                waiting.set(MERGE.uid, id)
                emitBotsChangedWindowEvent(bot.hostId, {
                  kinds: ['items'],
                  botIds: [bot.id],
                  itemUids: { [bot.id]: [MERGE.uid] }
                })
                setMessages((rows) => [...rows, message])
              }}
            >
              Ask
            </button>
            <button type="button" onClick={() => find.open?.()}>
              Find
            </button>
            <button type="button" onClick={() => targetBotLinkItem(SESSION, 'u-4')}>
              Reveal update
            </button>
            <button
              type="button"
              onClick={() =>
                setMessages((rows) => [
                  ...rows,
                  note('owner-answer', 'owner', [
                    {
                      ...EXPORT,
                      status: 'working',
                      event: 'commented',
                      text: 'CSV'
                    }
                  ])
                ])
              }
            >
              Record answer
            </button>
          </div>
        </div>
      </NativeChatToolRunWindowProvider>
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
