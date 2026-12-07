// Past asks in a bot chat, each labeled by where its item's events say it stands.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { BotItemStatus, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

const at = Date.parse('2026-11-14T15:14:00Z')
const owner = {
  target: { kind: 'local' as const },
  sessionId: 'chat-cos',
  worktreeId: `folder:${fixtureCos.folderWorkspaceId}`
}

const askEvent = (id: string, prompts: string[]): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-cos' },
  data: { ask: { questions: prompts.map((prompt) => ({ prompt, options: [] })) } },
  at
})
const answerEvent = (id: string, askId: string, text: string): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { answers: askId, text },
  at
})
/** Each item's status and newest events, as `bots.items.owner.show` answers them. */
const askReads: Record<string, { status: BotItemStatus; events: BotItemEvent[] }> = {
  'item-11': {
    status: 'working',
    events: [
      askEvent('e1', ['Use the sample file?']),
      answerEvent('e2', 'e1', 'Use the sample file? → Yes')
    ]
  },
  'item-12': {
    status: 'needs_you',
    events: [askEvent('e3', ['Release on Friday?']), askEvent('e4', ['Release on Monday instead?'])]
  },
  'item-13': {
    status: 'needs_you',
    events: [
      askEvent('e5', ['Which region first?', 'Notify customers?']),
      answerEvent('e6', 'e5', 'Which region first? → EU')
    ]
  },
  'item-14': { status: 'done', events: [] },
  // Sent anyway: the first line answered, the second skipped.
  'item-15': {
    status: 'working',
    events: [
      askEvent('e8', ['Which plan?', 'Which seat count?']),
      {
        ...answerEvent('e9', 'e8', 'Which plan? → Team'),
        data: {
          answers: 'e8',
          text: 'Which plan? → Team',
          decisions: [{ text: 'Team' }, null],
          skipped: [1]
        }
      }
    ]
  }
}

/** Past asks: answered, replaced, partly answered and still open, unloaded history, sent with a line
 *  skipped, a read pending, a read failed, and an older note that names no ask. */
export const pastAsks = defineFixture({
  width: 680,
  store: {
    folderWorkspaces: [
      makeFolderWorkspace({
        id: fixtureCos.folderWorkspaceId,
        projectGroupId: 'bots',
        name: fixtureCos.name,
        folderPath: '/home/fixture/.orca/bots/cos'
      })
    ],
    activeWorktreeId: `folder:${fixtureCos.folderWorkspaceId}`
  },
  setup: () => {
    stubBots([fixtureCos])
    const call = window.api.runtime.call
    Reflect.set(window.api, 'runtime', {
      ...window.api.runtime,
      call: async (request: Parameters<typeof call>[0]) => {
        const params: unknown = request.params
        const uid =
          params && typeof params === 'object' && 'item' in params ? String(params.item) : ''
        const read = askReads[uid]
        if (request.method === 'bots.items.owner.show' && uid === 'item-16') {
          return new Promise<never>(() => {})
        }
        if (request.method === 'bots.items.owner.show' && uid === 'item-17') {
          return { ok: false, error: { code: 'runtime_error', message: 'offline' } }
        }
        return request.method === 'bots.items.owner.show' && read
          ? { ok: true, result: { item: { uid, status: read.status }, events: read.events } }
          : call(request)
      }
    })
  },
  render: () => (
    <NativeChatVisualOwnerContext.Provider value={owner}>
      <div className="bg-chat-pane p-4">
        <NativeChatBotNeedsYouCards
          items={[
            { uid: 'item-11', questionId: 'e1', question: 'Use the sample file?' },
            { uid: 'item-12', questionId: 'e3', question: 'Release on Friday?' },
            { uid: 'item-12', questionId: 'e4', question: 'Release on Monday instead?' },
            {
              uid: 'item-13',
              questionId: 'e5',
              question: 'Which region first?\nNotify customers?'
            },
            { uid: 'item-14', questionId: 'e7', question: 'Keep the old intro?' },
            { uid: 'item-15', questionId: 'e8', question: 'Which plan?' },
            { uid: 'item-16', questionId: 'e10', question: 'Still loading: add a changelog?' },
            { uid: 'item-17', questionId: 'e11', question: 'Read failed: rotate the sample key?' },
            { uid: 'item-18', question: 'Older note with no question ID: keep the banner?' }
          ]}
        />
      </div>
    </NativeChatVisualOwnerContext.Provider>
  )
})
