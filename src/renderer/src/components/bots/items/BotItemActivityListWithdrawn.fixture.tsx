// A bot took its question back, in the item's Activity. The list's other rows are in
// BotItemActivityList.fixture.tsx.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { BotItemActivityList } from './BotItemActivityList'

const AT = new Date(2026, 10, 20, 15, 56).getTime()
const bot = { ...fixtureCos, name: 'Release helper' }
const item = makeTestBotItem(941, {
  title: 'Sign off the migrated UI changes',
  owner: { botId: fixtureCos.id, name: 'Release helper' },
  status: 'working'
})
const by = { kind: 'bot' as const, botId: fixtureCos.id, chatId: 'chat-home' }
const minutes = (n: number): number => AT + n * 60_000

// A bot took its question back: the line names it and its reason, one plain sentence as the CLI asks.
const WITHDRAW_REASON = 'Antigravity is signed in again, so the review can run without you.'
// The stress case: the 140-character limit with a long unbroken token, which wraps inside the row.
const LONG_TOKEN_REASON =
  'Signed in again; agy models listed gemini-4-neon-high-preview-experimental-build-20261128-x86_64-linux-gnu-release at 14:58 today, all fine.'
const withdrawnEvents = (note: string): BotItemEvent[] => [
  { id: 'e1', kind: 'made', actor: by, data: {}, at: minutes(0) },
  {
    id: 'e2',
    kind: 'status',
    actor: by,
    data: { from: 'needs_you', to: 'working', cause: 'withdrawn', note, ask: 2 },
    at: minutes(62)
  }
]

function Withdrawn({ note = WITHDRAW_REASON }: { note?: string }): React.JSX.Element {
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={item} events={withdrawnEvents(note)} />
    </div>
  )
}

export const withdrawn = defineFixture({ width: 340, render: () => <Withdrawn /> })
export const withdrawnWide = defineFixture({ width: 700, render: () => <Withdrawn /> })
export const withdrawnLongToken = defineFixture({
  width: 340,
  render: () => <Withdrawn note={LONG_TOKEN_REASON} />
})
