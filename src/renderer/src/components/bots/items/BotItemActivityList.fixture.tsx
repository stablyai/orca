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

const LONG = [
  'Two more ready for sign-off, no merge requested yet.',
  '',
  'The first keeps the decision context, a recommendation and the option tradeoffs on every owner question. The second shows calendar dates on older activity and keeps the pending tag beside the sender at narrow widths.',
  '',
  'Both passed the code and UX checks before opening, and each carries seeded before and after screenshots. That makes seven changes waiting on you. Approve all seven, or name the ones to change?',
  '',
  'One note: three of them share a base that goes stale tonight, so they need a rebase if still unmerged by then.'
].join('\n')

const events: BotItemEvent[] = [
  { id: 'e1', kind: 'made', actor: by, data: {}, at: minutes(0) },
  { id: 'e2', kind: 'commented', actor: by, data: { text: LONG }, at: minutes(4) },
  {
    id: 'e3',
    kind: 'status',
    actor: by,
    data: { from: 'needs_you', to: 'working' },
    at: minutes(10)
  },
  {
    id: 'e4',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Approve the first two; hold the rest until the rebase lands.' },
    at: minutes(20)
  },
  {
    id: 'e5',
    kind: 'commented',
    actor: by,
    data: {
      text: 'Done: the first two are approved. The rest wait on the rebase; I will post here once it lands.'
    },
    at: minutes(49)
  }
]

// The Activity as it reads on an item: event lines between message cards, each shown whole.
function Activity(): React.JSX.Element {
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={item} events={events} />
    </div>
  )
}

export const narrow = defineFixture({ width: 340, render: () => <Activity /> })
export const medium = defineFixture({ width: 560, render: () => <Activity /> })
export const wide = defineFixture({ width: 700, render: () => <Activity /> })

// Event lines with notes: at the narrowest pane each time goes under its line, so a note keeps the
// line's full width; wider panes keep the time beside it.
const noteEvents: BotItemEvent[] = [
  { id: 'n1', kind: 'made', actor: by, data: {}, at: minutes(0) },
  {
    id: 'n2',
    kind: 'status',
    actor: by,
    data: {
      from: 'working',
      to: 'needs_you',
      note: 'Two reviews are in; the second wants the release notes trimmed before sign-off.'
    },
    at: minutes(31)
  },
  {
    id: 'n3',
    kind: 'status',
    actor: by,
    data: {
      from: 'needs_you',
      to: 'working',
      note: 'Signed in again; the build list showed release-2026-11-20-x86_64-linux at 14:58, all fine.'
    },
    at: minutes(62)
  }
]

function NoteActivity(): React.JSX.Element {
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={item} events={noteEvents} />
    </div>
  )
}

export const withNoteNarrow = defineFixture({ width: 340, render: () => <NoteActivity /> })
export const withNoteMedium = defineFixture({ width: 560, render: () => <NoteActivity /> })
export const withNoteWide = defineFixture({ width: 700, render: () => <NoteActivity /> })

// A worker that stopped without a report shows the reason the chat's worker strip shows.
const stoppedItem = makeTestBotItem(1391, {
  title: 'Polish the workers strip',
  owner: { botId: fixtureCos.id, name: 'Release helper' },
  status: 'working',
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_4ef20e4e6a09',
      latest: null,
      title: 'Workers strip: scroll + legit rows, polish proposals',
      state: 'failed',
      host: null,
      startedAt: minutes(2),
      settledAt: minutes(30),
      report: null,
      reason: 'Agent process lost; its terminal host or session is gone',
      pr: null
    }
  ]
})

export const stoppedWorker = defineFixture({
  width: 420,
  render: () => (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={stoppedItem} events={events.slice(0, 1)} />
    </div>
  )
})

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
