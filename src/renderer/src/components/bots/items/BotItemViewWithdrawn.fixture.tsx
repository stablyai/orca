// Orca withdrew the question once the worker it was asked --while ended: the Activity row says why.
// The item view's other states are in BotItemView.fixture.tsx.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { BotItemBody } from './BotItemView'

const ASK = {
  context:
    'Drafts for the launch post are ready, fact-checked against the last two weeks of releases.',
  questions: [
    {
      prompt: 'Which draft goes out with the video tomorrow at 9 AM?',
      options: [{ label: 'A: smoother day with your agents' }, { label: 'B: tiny friction' }],
      recommended: 0
    }
  ]
}
const answered = makeTestBotItem(283, {
  title: 'Launch post: pick the draft',
  owner: { botId: fixtureCos.id, name: 'Launch helper' },
  status: 'working'
})
const asker = { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-home' }
const withdrawnView = {
  item: answered,
  eventsRead: true,
  refreshed: true,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {},
  events: [
    { id: 'e50', kind: 'made' as const, actor: asker, data: {}, at: Date.now() - 3 * 3_600_000 },
    {
      id: 'e51',
      kind: 'commented' as const,
      actor: asker,
      data: { text: 'readable copy', ask: ASK },
      at: Date.now() - 20 * 60_000
    },
    {
      id: 'e52',
      kind: 'status' as const,
      actor: asker,
      data: { from: 'working', to: 'needs_you' },
      at: Date.now() - 20 * 60_000
    },
    {
      id: 'e53',
      kind: 'status' as const,
      actor: { kind: 'orca' as const, why: 'ask-withdrawn' },
      data: {
        from: 'needs_you',
        to: 'working',
        cause: 'withdrawn',
        withdrawn: {
          kind: 'dispatch',
          ref: 'ctx_fixture',
          state: 'completed',
          title: 'Draft the launch post'
        },
        note: 'Ask withdrawn — worker "Draft the launch post" finished'
      },
      at: Date.now() - 5 * 60_000
    }
  ]
}

export const withdrawnQuestion = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[680px] flex-col bg-sidebar">
      <BotItemBody
        bot={{ ...fixtureCos, name: 'Launch helper' }}
        item={answered}
        view={withdrawnView}
      />
    </div>
  )
})
