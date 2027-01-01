import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent, BotItemLinkView } from '#shared/bots/items/bot-items'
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

const startedWorker = (
  ref: string,
  title: string,
  at: number,
  agent?: string
): BotItemLinkView => ({
  kind: 'dispatch',
  ref,
  latest: null,
  title,
  state: 'working',
  ...(agent ? { agent } : {}),
  host: null,
  startedAt: minutes(at),
  settledAt: null,
  report: null,
  pr: null
})

const startedItem = {
  ...item,
  links: [
    startedWorker('ctx_notes', 'Draft the release notes', 1, 'claude'),
    startedWorker('ctx_checks', 'Check the release build', 2, 'codex'),
    startedWorker('ctx_review', 'Review the upgrade steps', 3)
  ]
}

const startedWorkerEvents: BotItemEvent[] = [
  { id: 's1', kind: 'made', actor: by, data: { status: 'planned' }, at: minutes(-3) },
  {
    id: 's2',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Can you get the release ready?' },
    at: minutes(-2)
  },
  { ...events[2]!, at: minutes(4) }
]

function StartedWorkersActivity(): React.JSX.Element {
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={startedItem} events={startedWorkerEvents} />
    </div>
  )
}

export const startedWorkersInContext = defineFixture({
  width: 520,
  render: () => <StartedWorkersActivity />
})

export const startedWorkersNarrow = defineFixture({
  width: 340,
  render: () => <StartedWorkersActivity />
})

// A PR watch re-armed after its deadline, a second wait cancelled, and the live one: each link reads
// "set wait <name>" and each end one line with the chat it woke.
const PR = 'stablyai/orca#48061'
const watchFacts = (id: string) => ({
  id,
  name: `PR ${PR}`,
  on: ['ci_finished', 'review'].map((event) => ({ source: 'github', event, subject: PR }))
})
const recheck = { id: 'w3', name: 'Light recheck', on: [] }
const orca = { kind: 'orca' as const, why: 'wait' }
const waitEvents: BotItemEvent[] = [
  { id: 'w1', kind: 'made', actor: by, data: {}, at: minutes(0) },
  {
    id: 'w2',
    kind: 'linked',
    actor: by,
    data: { links: ['automation:w-a'], automations: [watchFacts('w-a')] },
    at: minutes(1)
  },
  {
    id: 'w3',
    kind: 'wait_ended',
    actor: orca,
    data: { ...watchFacts('w-a'), ending: { kind: 'deadline', at: minutes(120) }, chatId: 'c1' },
    at: minutes(120)
  },
  {
    id: 'w4',
    kind: 'linked',
    actor: by,
    data: { links: ['automation:w-b'], automations: [watchFacts('w-b')] },
    at: minutes(122)
  },
  {
    id: 'w5',
    kind: 'wait_ended',
    actor: orca,
    data: {
      ...watchFacts('w-b'),
      ending: {
        kind: 'event',
        at: minutes(150),
        event: { source: 'github', event: 'ci_finished' }
      },
      chatId: 'c1'
    },
    at: minutes(150)
  },
  {
    id: 'w6',
    kind: 'linked',
    actor: by,
    data: { links: ['automation:w3'], automations: [recheck] },
    at: minutes(151)
  },
  {
    id: 'w7',
    kind: 'wait_ended',
    actor: orca,
    data: { ...recheck, ending: { kind: 'cancelled', at: minutes(160) } },
    at: minutes(160)
  }
]

export const waitLines = defineFixture({
  width: 560,
  render: () => (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={item} events={waitEvents} />
    </div>
  )
})

const answeredOwnerEvents: BotItemEvent[] = [
  {
    id: 'a1',
    kind: 'commented',
    actor: by,
    data: {
      text: 'Staging checks finished.\n\nApprove deploying the staging build?\n   - Approve\n   - Hold',
      ask: {
        context: 'Staging checks finished.',
        questions: [
          {
            prompt: 'Approve deploying the staging build?',
            options: [{ label: 'Approve' }, { label: 'Hold' }]
          }
        ]
      }
    },
    at: minutes(1)
  },
  {
    id: 'a2',
    kind: 'commented',
    actor: by,
    data: {
      text: 'Added the latest migration summary to the staging run notes.'
    },
    at: minutes(2)
  },
  {
    id: 'a3',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: {
      text: 'Hold off on deploying until the migration finishes.',
      answers: 'a1'
    },
    at: minutes(12)
  }
]

export const answeredOwnerReply = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={item} events={answeredOwnerEvents} />
    </div>
  )
})

// Every row kind in a narrow Activity pane, with an edit's before and after open.
const everyKindItem = makeTestBotItem(1502, {
  title: 'Merge fix B and prepare the patch release',
  owner: { botId: fixtureCos.id, name: 'Release helper' },
  status: 'waiting',
  wait: { text: 'Release smoke check on the tag', at: minutes(200) },
  links: [
    {
      kind: 'dispatch',
      ref: 'ctx_failed',
      latest: null,
      title: 'Tag the patch release',
      state: 'failed',
      host: null,
      startedAt: minutes(40),
      settledAt: minutes(45),
      report: null,
      reason: 'Agent process lost; its terminal host or session is gone',
      pr: null
    },
    {
      kind: 'dispatch',
      ref: 'ctx_done',
      latest: null,
      title: 'Run the release smoke check',
      state: 'completed',
      host: null,
      startedAt: minutes(50),
      settledAt: minutes(70),
      report: { subject: 'Smoke check passed on the merge commit', body: null },
      pr: null
    }
  ]
})
const everyKindEvents: BotItemEvent[] = [
  { id: 'k1', kind: 'made', actor: by, data: {}, at: minutes(0) },
  {
    id: 'k2',
    kind: 'edited',
    actor: by,
    data: { fields: { doneMeans: { from: 'Fix B merged', to: 'Fix B merged and tagged' } } },
    at: minutes(1)
  },
  { id: 'k3', kind: 'linked', actor: by, data: { links: [PR] }, at: minutes(2) },
  {
    id: 'k4',
    kind: 'linked',
    actor: by,
    data: { links: ['automation:w-a'], automations: [watchFacts('w-a')] },
    at: minutes(3)
  },
  {
    id: 'k5',
    kind: 'wait_ended',
    actor: orca,
    data: { ...watchFacts('w-a'), ending: { kind: 'deadline', at: minutes(10) }, chatId: 'c1' },
    at: minutes(10)
  },
  { id: 'k6', kind: 'snoozed', actor: by, data: { until: minutes(90) }, at: minutes(11) },
  { id: 'k7', kind: 'unsnoozed', actor: orca, data: { early: true }, at: minutes(12) },
  { id: 'k8', kind: 'snoozed', actor: { kind: 'owner' }, data: {}, at: minutes(13) },
  { id: 'k9', kind: 'unsnoozed', actor: { kind: 'owner' }, data: {}, at: minutes(14) },
  {
    id: 'k10',
    kind: 'status',
    actor: by,
    data: { from: 'planned', to: 'working', note: noteEvents[2]!.data.note },
    at: minutes(15)
  },
  {
    id: 'k11',
    kind: 'commented',
    actor: by,
    data: { text: 'Merged fix B into main.' },
    at: minutes(20)
  },
  {
    id: 'k12',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Hold tagging until the smoke check passes.' },
    at: minutes(21)
  },
  { id: 'k13', kind: 'status', actor: by, data: { from: 'working', to: 'done' }, at: minutes(80) },
  {
    id: 'k14',
    kind: 'status',
    actor: { kind: 'owner' },
    data: { from: 'done', to: 'working' },
    at: minutes(90)
  },
  {
    id: 'k15',
    kind: 'status',
    actor: by,
    data: { from: 'working', to: 'waiting' },
    at: minutes(200)
  }
]

export const everyKindNarrow = defineFixture({
  width: 340,
  render: () => (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList bot={bot} item={everyKindItem} events={everyKindEvents} />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
  }
})

// A worker in each state: each is one row, and a running one counts up.
const HOUR = 60 * 60_000
const NOW = Date.now()
const stateWorker = (
  ref: string,
  title: string,
  fields: Partial<Extract<BotItemLinkView, { kind: 'dispatch' }>>
): BotItemLinkView => ({
  kind: 'dispatch',
  ref,
  latest: null,
  title,
  state: 'working',
  agent: 'claude',
  host: null,
  startedAt: null,
  settledAt: null,
  report: null,
  pr: null,
  ...fields
})
const workerStatesItem = {
  ...item,
  links: [
    stateWorker('ctx_old', 'Audit the release notes', {
      state: 'completed',
      startedAt: NOW - 75 * HOUR,
      settledAt: NOW - 73.8 * HOUR,
      report: { subject: 'Three notes were out of date; all fixed', body: null }
    }),
    stateWorker('ctx_lost', 'Tag the patch release', {
      state: 'failed',
      agent: 'codex',
      startedAt: NOW - 3 * HOUR,
      settledAt: NOW - 2.9 * HOUR,
      reason: 'Agent process lost; its terminal host or session is gone'
    }),
    stateWorker('ctx_stopped', 'Compare the two installers', {
      state: 'stopped',
      startedAt: NOW - 2 * HOUR,
      settledAt: NOW - 1.7 * HOUR
    }),
    stateWorker('ctx_far', 'Run the smoke check on the build server', {
      state: 'unknown',
      host: 'Build server',
      startedAt: NOW - HOUR
    }),
    stateWorker('ctx_live', 'Draft the release announcement', {
      startedAt: NOW - 12 * 60_000,
      earlierRunsMs: 5 * 60_000
    })
  ]
}

function WorkerStates(): React.JSX.Element {
  return (
    <div className="bg-sidebar px-3.5 py-3">
      <BotItemActivityList
        bot={bot}
        item={workerStatesItem}
        events={[{ ...events[0]!, at: NOW - 76 * HOUR }]}
      />
    </div>
  )
}

export const workerStates = defineFixture({ width: 520, render: () => <WorkerStates /> })
export const workerStatesNarrow = defineFixture({ width: 320, render: () => <WorkerStates /> })
