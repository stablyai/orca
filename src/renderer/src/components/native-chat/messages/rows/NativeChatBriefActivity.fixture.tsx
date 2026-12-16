import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatMessageList } from '../../NativeChatMessageList'

const now = Date.now()
const contents: Pick<NativeChatMessage, 'id' | 'role' | 'blocks'>[] = [
  {
    id: 'ask',
    role: 'user',
    blocks: [{ type: 'text', text: 'Can you check the changes?' }]
  },
  {
    id: 'memory',
    role: 'system',
    blocks: [
      {
        type: 'text',
        presentation: 'bot-context',
        text: 'Updated soul applied · Memory edited outside this chat',
        botContext: { botId: 'review', changed: ['soul', 'memory'] }
      }
    ]
  },
  {
    id: 'update',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'I’ll check which files changed.' }]
  },
  {
    id: 'command',
    role: 'assistant',
    blocks: [
      {
        type: 'tool-call',
        name: 'exec_command',
        state: 'running',
        input: { cmd: 'git status --short' }
      }
    ]
  }
]
const messages: NativeChatMessage[] = contents.map((row, i) => ({
  ...row,
  timestamp: now - 11000 + i,
  source: 'transcript'
}))

function workingChat(briefActivity: boolean) {
  return defineFixture({
    width: 640,
    store: {
      settings: {
        ...getDefaultSettings('/tmp'),
        uiLanguage: 'en',
        nativeChatAppearance: { briefActivity }
      }
    },
    render: () => (
      <div className="flex h-80 flex-col">
        <NativeChatMessageList
          session={{
            messages,
            agent: 'codex',
            sessionId: 'review',
            status: 'ready',
            readPhase: 'ready',
            hasMore: false,
            loadingEarlier: false,
            olderHistoryGeneration: 0,
            loadEarlier: async () => 'applied'
          }}
          isWorking
          workingStartedAt={now - 11000}
          turnActivity={{ kind: 'description', text: 'Running a command' }}
          expandSignal={false}
        />
      </div>
    )
  })
}
export const detailed = workingChat(false)
export const brief = workingChat(true)
