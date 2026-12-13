import { defineFixture } from '../../component-fixtures/component-fixture'
import type {
  ScheduleFireView,
  ScheduleView
} from '../../../../shared/cloud-bots/cloud-bots-schedule-wire'
import { BOT_DETAIL, installCloudBotsFixtureApi, ok } from './cloud-bots-api-fixtures'
import { CloudBotScheduleEditor } from './CloudBotScheduleEditor'
import { CloudBotScheduleFiresList } from './CloudBotScheduleFires'
import { CloudBotTimeZonePicker } from './CloudBotTimeZonePicker'
import { CloudBotSchedulesGroup, SCHEDULES_FEATURE } from './CloudBotSchedulesGroup'

const BOT = BOT_DETAIL.bot.botId
const USER = BOT_DETAIL.bot.createdByUserId
// Mondays 9:00 in New York across the 2027-03-14 DST change: 14:00 UTC before, 13:00 after.
const MAR_8 = Date.UTC(2027, 2, 8, 14, 0)
const WEEK = 7 * 86_400_000
const NEXT_RUNS = [MAR_8, MAR_8 + WEEK - 3_600_000, MAR_8 + 2 * WEEK - 3_600_000]
const POLICY = {
  missed: 'latest_within_grace',
  graceMs: 3_600_000,
  overlap: 'skip',
  minIntervalMinutes: 15
} as const

const fire = (patch: Partial<ScheduleFireView>): ScheduleFireView => ({
  fireKey: String(patch.at),
  kind: 'scheduled',
  slotAt: patch.at ?? null,
  outcome: 'accepted',
  detail: null,
  eventId: null,
  conversationId: null,
  runId: null,
  requestedByUserId: null,
  at: 0,
  ...patch
})

const FIRES: ScheduleFireView[] = [
  fire({
    fireKey: 'manual:1',
    kind: 'manual',
    slotAt: null,
    at: MAR_8 - 2 * 3_600_000,
    requestedByUserId: USER
  }),
  fire({
    at: MAR_8 - WEEK,
    outcome: 'skipped_overlap',
    detail: { openRunId: 'cbr_0123456789abcdef01234567', phase: 'needs_you' }
  }),
  fire({ at: MAR_8 - 2 * WEEK }),
  fire({
    at: MAR_8 - 3 * WEEK,
    outcome: 'missed',
    detail: { dueAt: MAR_8 - 3 * WEEK, seenAt: MAR_8 - 3 * WEEK + 7_200_000 }
  }),
  fire({
    at: MAR_8 - 4 * WEEK,
    outcome: 'skipped_capacity',
    detail: { reason: 'bot_waiting_for_capacity' }
  })
]

const schedule = (patch: Partial<ScheduleView>): ScheduleView => ({
  scheduleId: 'cbj_0123456789abcdef01234567',
  botId: BOT,
  routeId: 'cbo_0123456789abcdef01234567',
  name: 'Weekly dependency check',
  prompt: 'Update outdated dependencies and open a PR if tests pass.',
  cron: '0 9 * * 1',
  timezone: 'America/New_York',
  conversationMode: 'new',
  state: 'active',
  nextRunAt: MAR_8,
  policy: POLICY,
  lastFire: FIRES[0]!,
  etag: '1',
  createdByUserId: USER,
  createdAt: MAR_8 - 10 * WEEK,
  updatedAt: MAR_8 - WEEK,
  stateChangedByUserId: null,
  stateChangedAt: null,
  ...patch
})

const SCHEDULES = [
  schedule({}),
  schedule({
    scheduleId: 'cbj_0123456789abcdef01234568',
    name: 'Flaky test triage',
    cron: '30 8 * * 1-5',
    timezone: 'Europe/Berlin',
    conversationMode: 'single',
    state: 'paused',
    nextRunAt: null
  }),
  schedule({
    scheduleId: 'cbj_0123456789abcdef0123456a',
    name: 'Standup notes',
    cron: '0 9 * * 1,3,5',
    timezone: 'Europe/London',
    nextRunAt: MAR_8 + 2 * 86_400_000
  }),
  schedule({
    scheduleId: 'cbj_0123456789abcdef01234569',
    name: 'Release notes',
    cron: '0 17 1,15 * *',
    state: 'stopped',
    nextRunAt: null
  })
]

const install = (): void =>
  installCloudBotsFixtureApi(
    {
      listSchedules: () => ok({ schedules: SCHEDULES }),
      listScheduleFires: () => ok({ fires: FIRES, nextBefore: null }),
      previewSchedule: () => ok({ ok: true, nextRuns: NEXT_RUNS, policy: POLICY })
    },
    [SCHEDULES_FEATURE]
  )

/** Active, paused and stopped schedules, as a `configure` holder sees them. */
export const list = defineFixture({
  width: 600,
  setup: install,
  render: () => (
    <div className="p-4">
      <CloudBotSchedulesGroup bot={BOT_DETAIL} />
    </div>
  )
})

/** A member who can only ask: Run now, no edit or on/off. */
export const askOnly = defineFixture({
  width: 600,
  setup: install,
  render: () => (
    <div className="p-4">
      <CloudBotSchedulesGroup
        bot={{ ...BOT_DETAIL, me: { ...BOT_DETAIL.me, capabilities: ['inspect', 'ask'] } }}
      />
    </div>
  )
})

/** Recent runs: by hand, skipped while the last run was open, missed and no capacity. */
export const recentRuns = defineFixture({
  width: 600,
  render: () => (
    <div className="p-4">
      <CloudBotScheduleFiresList fires={FIRES} />
    </div>
  )
})

/** Editing a weekly 9:00 New York rule: next runs cross the March DST change on both clocks. */
export const editorAcrossDst = defineFixture({
  width: 640,
  setup: install,
  render: () => (
    <CloudBotScheduleEditor
      open
      onOpenChange={() => {}}
      schedule={SCHEDULES[0]!}
      saving={false}
      onSave={async () => true}
    />
  )
})

/** A rule under the 15-minute floor: the server's preview says why. */
export const editorTooFrequent = defineFixture({
  width: 640,
  setup: () =>
    installCloudBotsFixtureApi(
      {
        previewSchedule: () =>
          ok({ ok: false, reason: 'too_frequent', nextRuns: [], policy: POLICY })
      },
      [SCHEDULES_FEATURE]
    ),
  render: () => (
    <CloudBotScheduleEditor
      open
      onOpenChange={() => {}}
      schedule={schedule({ cron: '*/5 * * * *' })}
      saving={false}
      onSave={async () => true}
    />
  )
})

/** A custom rule reads in words under the cron field. */
export const editorCustomRule = defineFixture({
  width: 640,
  setup: install,
  render: () => (
    <CloudBotScheduleEditor
      open
      onOpenChange={() => {}}
      schedule={schedule({ cron: '0 17 1,15 * *' })}
      saving={false}
      onSave={async () => true}
    />
  )
})

/** The zone picker, open: cities with their abbreviations, this computer's zone first. */
export const zonePicker = defineFixture({
  width: 420,
  render: () => (
    <div className="h-[380px] p-4">
      <CloudBotTimeZonePicker value="America/New_York" onChange={() => {}} defaultOpen />
    </div>
  )
})
