// Past asks in a bot chat, each labeled by where its item's events say it stands.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { BotItemNoteEntry, BotItemNoteView } from '../../../../../shared/bots/bot-item-note'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { NativeChatBotItemNoteRow } from './NativeChatBotItemNoteRow'

const at = Date.parse('2026-11-14T15:14:00Z')
const item = (number: number, title: string) => ({
  uid: `item-${number}`,
  number,
  title,
  status: 'needs_you' as const
})

function Rows({ notes }: { notes: BotItemNoteView[] }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3 bg-chat-pane p-4">
      {notes.map((note) => (
        <NativeChatBotItemNoteRow key={note.noteId} note={note} timestamp={at} />
      ))}
    </div>
  )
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
const askReads: Record<string, { status: BotItemNoteEntry['status']; events: BotItemEvent[] }> = {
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
  'item-14': { status: 'done', events: [] }
}

const askNote = (
  noteId: string,
  number: number,
  title: string,
  question: { id: string; text: string }
): BotItemNoteView => ({
  noteId,
  by: 'bot',
  entries: [
    { ...item(number, title), event: 'commented', text: question.text, question },
    { ...item(number, title), event: 'status', from: 'working', to: 'needs_you' }
  ]
})

/** Past asks: answered, replaced by a later ask, partly answered and still open, and one whose
 *  replies are on an earlier page. */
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
        return request.method === 'bots.items.owner.show' && read
          ? { ok: true, result: { item: { uid, status: read.status }, events: read.events } }
          : call(request)
      }
    })
  },
  render: () => (
    <Rows
      notes={[
        askNote('q1', 11, 'Sample import', { id: 'e1', text: 'Use the sample file?' }),
        askNote('q2', 12, 'Release checklist', { id: 'e3', text: 'Release on Friday?' }),
        askNote('q3', 12, 'Release checklist', { id: 'e4', text: 'Release on Monday instead?' }),
        askNote('q4', 13, 'Rollout plan', {
          id: 'e5',
          text: 'Which region first?\nNotify customers?'
        }),
        askNote('q5', 14, 'Old onboarding copy', { id: 'e7', text: 'Keep the old intro?' })
      ]}
    />
  )
})
