import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../appearance/native-chat-appearance-style'

const START = Date.now() - 171_000
const ROWS = ['ask', 'reply', 'command', 'finished-thought', 'follow-up', 'thought']

function row(
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks']
): NativeChatMessage {
  return { id, role, timestamp: START + ROWS.indexOf(id), source: 'transcript', blocks }
}

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    body,
    sequence,
    observedAt: START,
    turnScope: { kind: 'turn', turnItemId: 'turn' }
  }
}

/** The host's record of one running turn that owns every row, the follow-up included. */
function journalOf(messages: readonly NativeChatMessage[]): AgentJournalRenderItem[] {
  return [
    ...messages.map(({ id, role, blocks }, index) =>
      item(
        id,
        index * 2,
        blocks[0]?.type === 'tool-call' && blocks[0].state === 'running'
          ? {
              kind: 'tool-call',
              name: blocks[0].name,
              input: blocks[0].input,
              callId: blocks[0].callId,
              state: 'running'
            }
          : {
              kind: 'message',
              role: role === 'user' ? 'user' : 'assistant',
              blocks
            }
      )
    ),
    item('turn', 1, {
      kind: 'turn',
      turnId: 'turn',
      state: 'running',
      userItemId: 'ask',
      startedAt: START
    })
  ].toSorted((a, b) => a.sequence - b.sequence)
}

function MidTurn({
  command,
  messageSent,
  finishedThought = false,
  unsent = false,
  mixed = false,
  thought = false
}: {
  command: 'running' | 'completed'
  messageSent: boolean
  finishedThought?: boolean
  unsent?: boolean
  mixed?: boolean
  thought?: boolean
}): React.JSX.Element {
  const session: NativeChatLiveSession = {
    agent: 'claude',
    sessionId: 'mid-turn-message',
    status: 'ready',
    readPhase: 'ready',
    readCurrent: true,
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages: [
      row('ask', 'user', [{ type: 'text', text: 'Wait one day between notices.' }]),
      row('reply', 'assistant', [{ type: 'text', text: 'One day it is. Reading the callers.' }]),
      {
        ...row('command', 'assistant', [
          {
            type: 'tool-call',
            callId: 'callers',
            name: 'Bash',
            input: { command: 'rg notice src', description: 'Find every caller' },
            state: command
          },
          ...(mixed ? [{ type: 'text' as const, text: 'Found both callers.' }] : [])
        ]),
        completedAt: command === 'completed' ? START + 2 : undefined
      },
      ...(finishedThought
        ? [
            {
              ...row('finished-thought', 'reasoning', [
                { type: 'text', text: 'Two callers matter.' }
              ]),
              state: 'completed' as const
            }
          ]
        : []),
      ...(messageSent
        ? [
            {
              ...row('follow-up', 'user', [{ type: 'text', text: 'Then review it once more.' }]),
              ...(unsent && { unsent: true as const })
            }
          ]
        : []),
      ...(thought
        ? [
            {
              ...row('thought', 'reasoning', [{ type: 'text', text: 'A review comes next.' }]),
              state: 'running' as const
            }
          ]
        : [])
    ]
  }
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <div
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex h-100 flex-col`}
      style={nativeChatAppearanceStyle({ theme })}
    >
      <NativeChatMessageList
        session={session}
        isWorking
        workingStartedAt={START}
        expandSignal={false}
        journalHostWork={{ hostClockOffsetMs: 0 }}
        journalItems={journalOf(session.messages.filter((message) => !message.unsent))}
      />
    </div>
  )
}

export const thinkingAfterMessage = defineFixture({
  width: 640,
  render: () => <MidTurn command="completed" messageSent />
})
export const messageAfterThought = defineFixture({
  width: 640,
  render: () => <MidTurn command="completed" messageSent finishedThought />
})
export const thoughtAfterMessage = defineFixture({
  width: 640,
  render: () => <MidTurn command="completed" messageSent thought />
})
export const thinkingAfterCommand = defineFixture({
  width: 640,
  render: () => <MidTurn command="completed" messageSent={false} />
})
export const commandRunning = defineFixture({
  width: 640,
  render: () => <MidTurn command="running" messageSent />
})

export const mixedCommand = defineFixture({
  width: 640,
  render: () => <MidTurn command="completed" messageSent mixed />
})

export const unsentMessage = defineFixture({
  width: 640,
  render: () => <MidTurn command="completed" messageSent unsent />
})
