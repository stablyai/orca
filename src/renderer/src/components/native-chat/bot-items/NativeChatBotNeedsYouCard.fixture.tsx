import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemAskText, type BotItemAsk } from '#shared/bots/items/bot-item-ask'
import { botItemQuestionView } from '#shared/bots/items/bot-item-question-view'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

const owner = {
  target: { kind: 'local' as const },
  sessionId: 'home',
  worktreeId: folderWorkspaceKey(fixtureCos.folderWorkspaceId)
}

type Host = {
  reply?: 'holds' | 'refuses' | 'fails'
  waitingAsk?: string
  /** Reads after the first fail, as when the host goes away, or show the answer. */
  rereads?: 'fail' | 'answered'
}

// Live reads are kept for the session, so each fixture asks about its own item.
let asked = 0

/** One asked item on a host that answers its reads and takes, holds or refuses its answer. */
function askFixture(ask: BotItemAsk, host: Host = {}, press?: string) {
  const text = botItemAskText(ask)
  // As the host's note carries it: the prompts, without the context.
  const question = ask.questions.map(({ prompt }) => prompt).join('\n')
  let reads = 0
  asked += 1
  const item = makeTestBotItem(asked, {
    owner: { botId: fixtureCos.id, name: fixtureCos.name },
    title: 'Export default',
    status: 'needs_you',
    question: botItemQuestionView('e4', { text, ask }),
    waitingAsk: host.waitingAsk ?? 'e4'
  })
  return defineFixture({
    width: 520,
    store: { workspaceSessionReady: true },
    setup: () => {
      stubBots([fixtureCos])
      const { runtime } = window.api
      const { call } = runtime
      Reflect.set(runtime, 'call', async (request: Parameters<typeof call>[0]) => {
        if (request.method === 'bots.items.owner.show') {
          reads += 1
          if (reads > 1 && host.rereads === 'fail') {
            return { ok: false, error: { code: 'runtime_error', message: 'Offline.' } }
          }
          const shown =
            reads > 1 && host.rereads === 'answered'
              ? { ...item, status: 'working', waitingAsk: null, lastEventId: 'e11' }
              : item
          return { ok: true, result: { item: shown, events: [] } }
        }
        if (request.method === 'bots.items.owner.comment') {
          if (host.reply === 'holds') {
            return new Promise(() => {})
          }
          return host.reply
            ? {
                ok: false,
                error:
                  host.reply === 'refuses'
                    ? { code: 'item_changed', message: 'The question was replaced.' }
                    : { code: 'runtime_error', message: 'Could not reach the server.' }
              }
            : { ok: true, result: { eventId: 'e11' } }
        }
        return call(request)
      })
    },
    render: () => (
      <NativeChatVisualOwnerContext.Provider value={owner}>
        <div
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} p-4`}
          style={nativeChatAppearanceStyle({
            theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light'
          })}
        >
          <NativeChatBotNeedsYouCards items={[{ uid: item.uid, questionId: 'e4', question }]} />
        </div>
      </NativeChatVisualOwnerContext.Provider>
    ),
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      if (press) {
        const options = [...frame.querySelectorAll<HTMLButtonElement>('[role="group"] button')]
        const option = options.find((candidate) => candidate.textContent === press)
        option?.focus()
        option?.click()
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      if (host.rereads) {
        emitBotsChangedWindowEvent('local', {
          kinds: ['items'],
          itemUids: { [fixtureCos.id]: [item.uid] }
        })
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
  })
}

const EXPORT: BotItemAsk = {
  context:
    'The settings page saves both. **CSV** opens in a spreadsheet, JSON keeps nested fields. Pick what new exports use; people can still change it per export.',
  questions: [
    {
      prompt: 'Which format should new exports use by default?',
      options: [{ label: 'CSV' }, { label: 'JSON' }, { label: 'Ask each time' }],
      recommended: 0
    }
  ]
}

const LONG: BotItemAsk = {
  context:
    'The 4 PM train has 11 changes in it, two of them migrations.\n\n- Merging now ships this fix alone.\n- Waiting ships it with the train.\n- Holding leaves the crash in for another day, and three people have reported it since this morning.\n\nThe review is clean and CI is green.',
  questions: [
    {
      prompt: 'Merge the reconnect fix now, or wait for the 4 PM release train with the rest?',
      options: [
        { label: 'Merge now', detail: 'Ships alone in about 20 minutes' },
        { label: 'Wait for the train', detail: 'Ships with the migrations at 4 PM' },
        { label: 'Hold until tomorrow, after the on-call handover has read the crash reports' }
      ],
      recommended: 1
    }
  ]
}

export const waiting = askFixture(EXPORT)
export const details = askFixture(LONG)
export const sending = askFixture(EXPORT, { reply: 'holds' }, 'CSV')
export const taken = askFixture(EXPORT, {}, 'CSV')
export const answered = askFixture(EXPORT, { rereads: 'answered' }, 'CSV')
export const unread = askFixture(EXPORT, { rereads: 'fail' })
export const refused = askFixture(EXPORT, { reply: 'refuses' }, 'CSV')
export const notSent = askFixture(EXPORT, { reply: 'fails' }, 'CSV')
// Answered on its item: today's row, with its arrow.
export const severalDecisions = askFixture({
  questions: [...EXPORT.questions, { prompt: 'Keep the old format too?', options: [] }]
})
export const severalPicks = askFixture({
  ...EXPORT,
  questions: [{ ...EXPORT.questions[0]!, multi: true }]
})
export const replaced = askFixture(EXPORT, { waitingAsk: 'e9' })
