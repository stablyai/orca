import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotTidyUpView } from '../../../../../shared/bots/soul-memory/bot-tidy-up'
import { BotTidyUpSection } from '../../settings/bots/BotTidyUpSection'
import { BotTidyUpLine } from './BotTidyUpLine'
import { BotTidyUpReview } from './BotTidyUpReview'

const releaseManager: Bot = {
  id: 'bot-release',
  name: 'Release Manager',
  hostId: 'local',
  folder: 'release-manager',
  folderWorkspaceId: 'fw-release',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-release',
  createdAt: 1,
  updatedAt: 1
}

const DEC_8_EVENING = new Date(2026, 11, 8, 23, 37).getTime()

const LEARNED_POOL = [
  'Owner prefers short status replies, three lines at most, with the blocker first.',
  'Weekly report goes to the ops channel on Friday afternoons, not the team thread.',
  'Staging deploys need a heads-up in the release thread before they start.',
  'Use metric units in all summaries; the team is spread across three time zones.',
  'Invoices are approved by the finance lead, never by the person who filed them.',
  'Bug reports should link the failing run before anything else.',
  'Mornings are for reviews; avoid booking calls before 11.',
  'The demo workspace is reset every Sunday night, so do not store notes there.',
  'Release notes use plain words and skip internal ticket numbers.',
  'Design feedback goes in the shared board, one card per screen.',
  'On-call handoff happens at 6 PM local time with a two-line summary.',
  'Customer names stay out of public channels; use the account code instead.'
]

const LONG_FACT =
  'Owner prefers short status replies, but when a deploy fails the reply should include the failing step, the exact command that was run, the path to the log (workspace/pipelines/nightly/run-logs/2026-12-08T23-37-11Z/stage-integration-tests/output.txt) and a one-line guess at the cause, all before any greeting or apology.'

const RUN: NonNullable<BotTidyUpView['last']> = {
  at: DEC_8_EVENING,
  tookMs: 60_000,
  chats: 3,
  rowId: 'row-1',
  learned: LEARNED_POOL.slice(0, 4),
  replaced: [],
  filed: [],
  moved: 0,
  merged: 0,
  undone: false
}

const RUN_WITH_TIDIED: NonNullable<BotTidyUpView['last']> = {
  ...RUN,
  merged: 3,
  replaced: ['Standup is at 9:30 (now 10:00)'],
  filed: [{ topic: 'deploys', count: 2 }],
  moved: 4
}

const VIEW: BotTidyUpView = {
  setting: { on: true, every: 'night', at: '03:00' },
  last: RUN,
  running: false,
  turnedOff: null,
  error: null
}

function stubTidyUp(view: BotTidyUpView): () => void {
  return () => {
    const runtime: unknown = window.api.runtime
    Reflect.set(window.api, 'runtime', {
      ...(typeof runtime === 'object' ? runtime : {}),
      call: async ({ method }: { method: string }) =>
        method === 'bots.tidyUp.get'
          ? { ok: true, result: { tidyUp: view } }
          : { ok: false, error: { code: 'runtime_error', message: method } }
    })
  }
}

const update = async (): Promise<Bot | null> => null

export const summary = defineFixture({
  width: 640,
  render: () => <BotTidyUpReview run={RUN} open onOpenChange={() => {}} onUndo={() => {}} />
})

export const expanded = defineFixture({
  width: 640,
  render: () => (
    <BotTidyUpReview run={RUN_WITH_TIDIED} open onOpenChange={() => {}} onUndo={() => {}} />
  ),
  interact: () => {
    const rows = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] ul button')
    )
    rows.at(0)?.click()
    rows.at(-1)?.click()
  }
})

export const longLine = defineFixture({
  width: 640,
  render: () => (
    <BotTidyUpReview
      run={{ ...RUN, learned: [LONG_FACT, ...LEARNED_POOL.slice(1, 4)] }}
      open
      onOpenChange={() => {}}
      onUndo={() => {}}
    />
  ),
  interact: () => {
    document.querySelector<HTMLButtonElement>('[role="dialog"] ul button')?.click()
  }
})

export const nothingLearned = defineFixture({
  width: 640,
  render: () => (
    <BotTidyUpReview
      run={{ ...RUN_WITH_TIDIED, learned: [] }}
      open
      onOpenChange={() => {}}
      onUndo={() => {}}
    />
  )
})

export const undone = defineFixture({
  width: 640,
  render: () => (
    <BotTidyUpReview
      run={{ ...RUN, undone: true }}
      open
      onOpenChange={() => {}}
      onUndo={() => {}}
    />
  )
})

export const undoConfirm = defineFixture({
  width: 640,
  render: () => <BotTidyUpReview run={RUN} open onOpenChange={() => {}} onUndo={() => {}} />,
  interact: () => {
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      '[data-slot="dialog-footer"] button'
    )
    buttons[0]?.click()
  }
})

export const settings = defineFixture({
  width: 860,
  setup: stubTidyUp(VIEW),
  render: () => <BotTidyUpSection bot={releaseManager} update={update} />
})

export const turnedOff = defineFixture({
  width: 860,
  setup: stubTidyUp({
    ...VIEW,
    setting: { on: false, every: 'night', at: '03:00' },
    turnedOff: "The last tidy-up didn't reply with a new MEMORY.md."
  }),
  render: () => (
    <BotTidyUpSection bot={{ ...releaseManager, tidyUp: { on: false } }} update={update} />
  )
})

export const homeLine = defineFixture({
  width: 640,
  render: () => <BotTidyUpLine note={{ botId: releaseManager.id, changes: 17 }} />
})

export const homeLineOneChange = defineFixture({
  width: 640,
  render: () => <BotTidyUpLine note={{ botId: releaseManager.id, changes: 1 }} />
})

export const homeLineFocused = defineFixture({
  width: 640,
  render: () => <BotTidyUpLine note={{ botId: releaseManager.id, changes: 2 }} />,
  interact: (frame) => frame.querySelector('button')?.focus()
})

/** Twelve learned facts plus tidied lines: the summary scrolls cleanly inside the window. */
export const longSummary = defineFixture({
  width: 640,
  render: () => (
    <BotTidyUpReview
      run={{ ...RUN_WITH_TIDIED, learned: LEARNED_POOL }}
      open
      onOpenChange={() => {}}
      onUndo={() => {}}
    />
  )
})

const reviewWith = (learned: string[]) => () => (
  <BotTidyUpReview run={{ ...RUN, learned }} open onOpenChange={() => {}} onUndo={() => {}} />
)

/** Show all: three rows (none), six rows (one more) and forty rows (capped inner scroll). */
export const threeRows = defineFixture({ width: 640, render: reviewWith(LEARNED_POOL.slice(0, 3)) })
export const sixRows = defineFixture({ width: 640, render: reviewWith(LEARNED_POOL.slice(0, 6)) })
const FORTY = Array.from({ length: 40 }, (_, i) => `${LEARNED_POOL[i % 12]} (${i + 1})`)
export const fortyRows = defineFixture({ width: 640, render: reviewWith(FORTY) })
export const fortyRowsShowAll = defineFixture({
  width: 640,
  render: reviewWith(FORTY),
  interact: () =>
    document.querySelector<HTMLButtonElement>('[role="dialog"] button:not(ul button)')?.click()
})
export const fiveRowsAndTidied = defineFixture({
  width: 640,
  render: () => (
    <BotTidyUpReview
      run={{ ...RUN_WITH_TIDIED, learned: LEARNED_POOL.slice(0, 5) }}
      open
      onOpenChange={() => {}}
      onUndo={() => {}}
    />
  )
})
