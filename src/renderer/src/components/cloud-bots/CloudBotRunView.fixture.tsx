import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotRunView } from './CloudBotRunView'
import { CloudBotRunContainer } from './CloudBotRunContainer'
import { CloudBotHandbackDialog } from './CloudBotHandbackDialog'
import { CloudBotNeedsYouList } from './CloudBotNeedsYouList'
import type { CloudBotRunActions } from './cloud-bot-run-actions'
import type { RunDetail } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import {
  FIXTURE_ME,
  FIXTURE_NOW,
  NEEDS_YOU,
  PENDING,
  RUNS,
  installCloudBotsFixtureApi
} from './cloud-bots-api-fixtures'
import { BLOCKED_RUN, BLOCKED_RUN_READER, BLOCKERS } from './cloud-bots-run-fixtures'
import { RUN } from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'

const noop = (): void => {}
const ACTIONS: CloudBotRunActions = {
  stop: noop,
  retry: noop,
  followUp: async () => true,
  inspect: noop,
  reviewDiff: noop,
  publish: noop,
  merge: noop,
  reverifyMerge: noop,
  cancelMerge: noop,
  takeover: noop,
  handback: noop,
  openWorkspace: noop,
  continueInOwnWorkspace: noop
}

const view = (
  run: RunDetail,
  children?: React.ReactNode,
  blockers?: Parameters<typeof CloudBotRunView>[0]['blockers']
) => (
  <div className="p-4">
    <CloudBotRunView
      run={run}
      {...(blockers ? { blockers } : {})}
      meUserId={FIXTURE_ME}
      actions={ACTIONS}
      onBack={noop}
      now={FIXTURE_NOW}
    >
      {children}
    </CloudBotRunView>
  </div>
)

export const publishing = defineFixture({ width: 640, render: () => view(RUNS.publishing) })

export const needsYou = defineFixture({
  width: 640,
  render: () =>
    view(
      RUNS.needsYou,
      <section className="rounded-lg border border-border px-3 py-1">
        <CloudBotNeedsYouList
          items={NEEDS_YOU.slice(0, 1)}
          handlers={{ answer: async () => true, review: noop, act: noop }}
        />
      </section>
    )
})

/** Blocked, with the server's text for its one blocker under "Blocked". */
export const blockedOne = defineFixture({
  width: 640,
  render: () => view(BLOCKED_RUN, undefined, [BLOCKERS.dispatch])
})

/** Two blockers, one with a code this build doesn't know: both show their server text. */
export const blockedTwo = defineFixture({
  width: 640,
  render: () => view(BLOCKED_RUN, undefined, [BLOCKERS.dispatch, BLOCKERS.unknownCode])
})

/** A blocker with no prompt: its title shows. */
export const blockedNoPrompt = defineFixture({
  width: 640,
  render: () => view(BLOCKED_RUN, undefined, [BLOCKERS.noPrompt])
})

/** A reader the server sends no blocker items (no operate, or someone else's private run). */
export const blockedNonOperator = defineFixture({
  width: 640,
  render: () => view(BLOCKED_RUN_READER, undefined, [])
})

export const noReviewer = defineFixture({ width: 640, render: () => view(RUNS.noReviewer) })

export const uncertain = defineFixture({ width: 640, render: () => view(RUNS.uncertain) })

export const finished = defineFixture({ width: 640, render: () => view(RUNS.finished) })

export const waitingReview = defineFixture({ width: 640, render: () => view(RUNS.waitingReview) })

export const reviewEnded = defineFixture({ width: 640, render: () => view(RUNS.reviewEnded) })

export const rebuiltAfterHandback = defineFixture({
  width: 640,
  render: () => view(RUNS.rebuiltAfterHandback)
})

export const originalKept = defineFixture({ width: 640, render: () => view(RUNS.originalKept) })

export const prOpenMergeable = defineFixture({ width: 640, render: () => view(RUNS.prOpen) })

export const waitingMerge = defineFixture({ width: 640, render: () => view(RUNS.waitingMerge) })

export const mergeBlocked = defineFixture({ width: 640, render: () => view(RUNS.mergeBlocked) })

export const deliveryFailed = defineFixture({ width: 640, render: () => view(RUNS.deliveryFailed) })

export const working = defineFixture({ width: 640, render: () => view(RUNS.working) })

export const failed = defineFixture({ width: 640, render: () => view(RUNS.failed) })

export const takeoverFencing = defineFixture({
  width: 640,
  render: () => view(RUNS.takeoverFencing)
})

export const takeoverActive = defineFixture({ width: 640, render: () => view(RUNS.takeoverActive) })

/** An inspect-only member: no stop, retry, take over or publish. */
export const inspectOnly = defineFixture({
  width: 640,
  render: () => view({ ...RUNS.working, me: { capabilities: ['ask', 'inspect'] } })
})

const container = () => (
  <div className="p-4">
    <CloudBotRunContainer
      runId={RUN}
      meUserId={FIXTURE_ME}
      needsYou={[]}
      onNeedsYouChanged={noop}
    />
  </div>
)

export const loading = defineFixture({
  width: 640,
  setup: () => installCloudBotsFixtureApi({ getRun: PENDING }),
  render: container
})

export const error = defineFixture({
  width: 640,
  setup: () =>
    installCloudBotsFixtureApi({
      getRun: () => ({ ok: false, error: { code: 'unreachable', status: null } })
    }),
  render: container
})

export const handbackConfirm = defineFixture({
  width: 520,
  render: () => (
    <div className="h-[300px]">
      <CloudBotHandbackDialog
        open
        onOpenChange={noop}
        taskTitle="Fix the retry test"
        workRef={RUNS.takeoverActive.workspaces[0].workRef}
        onConfirm={noop}
      />
    </div>
  )
})
