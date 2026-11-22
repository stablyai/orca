import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotPage } from './CloudBotPage'
import type { CloudBotPageRequest } from './cloud-bot-page-open'
import {
  BOT_DETAIL,
  CHECKS,
  NEEDS_YOU,
  PENDING,
  RUNS,
  RUN_LIST,
  installCloudBotsFixtureApi,
  ok
} from './cloud-bots-fixture-data'
import { BOT, bot, me } from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import type { BotSummary } from '../../../../shared/cloud-bots/cloud-bots-wire'

const page = (request: Omit<CloudBotPageRequest, 'key'>) => () => (
  <div className="h-[720px]">
    <CloudBotPage request={{ ...request, key: 1 }} />
  </div>
)

const live = () =>
  installCloudBotsFixtureApi({
    getBot: () => ok(BOT_DETAIL),
    listRuns: () => ok(RUN_LIST),
    needsYou: () => ok({ items: NEEDS_YOU }),
    getRun: () => ok(RUNS.needsYou),
    getSetupChecks: () => ok(CHECKS.running),
    listBots: () => ok({ bots: [{ ...bot, me } as BotSummary] }),
    getOrgSettings: () =>
      ok({ settings: { blockBotMerges: false, setByUserId: null, setAt: null } })
  })

export const runs = defineFixture({
  width: 760,
  setup: live,
  render: page({ botId: BOT, view: 'runs' })
})

export const runDetail = defineFixture({
  width: 760,
  setup: live,
  render: page({ botId: BOT, view: 'runs', runId: RUNS.needsYou.runId })
})

export const needsYouTab = defineFixture({
  width: 760,
  setup: live,
  render: page({ botId: BOT, view: 'needs-you' })
})

/** Right after Create: setup checks still running. */
export const settingsAfterCreate = defineFixture({
  width: 760,
  setup: live,
  render: page({ botId: BOT, view: 'settings', checkId: 'chk_1' })
})

/** A new bot with no runs yet. */
export const emptyRuns = defineFixture({
  width: 760,
  setup: () =>
    installCloudBotsFixtureApi({
      getBot: () => ok(BOT_DETAIL),
      listRuns: () => ok({ runs: [], nextBefore: null }),
      needsYou: () => ok({ items: [] })
    }),
  render: page({ botId: BOT, view: 'runs' })
})

export const loading = defineFixture({
  width: 760,
  setup: () =>
    installCloudBotsFixtureApi({ getBot: PENDING, listRuns: PENDING, needsYou: PENDING }),
  render: page({ botId: BOT, view: 'runs' })
})

/** The team's cloud bots, with what needs you across them. */
export const teamList = defineFixture({
  width: 760,
  setup: live,
  render: page({ botId: null, view: 'runs' })
})

/** No cloud bots yet. */
export const teamEmpty = defineFixture({
  width: 760,
  setup: () =>
    installCloudBotsFixtureApi({
      listBots: () => ok({ bots: [] }),
      needsYou: () => ok({ items: [] })
    }),
  render: page({ botId: null, view: 'runs' })
})

export const teamError = defineFixture({
  width: 760,
  setup: () =>
    installCloudBotsFixtureApi({
      listBots: () => ({ ok: false, error: { code: 'not_available', status: 403 } }),
      needsYou: () => ok({ items: [] })
    }),
  render: page({ botId: null, view: 'runs' })
})
