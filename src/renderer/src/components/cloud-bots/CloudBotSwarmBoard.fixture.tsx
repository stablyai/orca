import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotSwarmBoard, type CloudBotSwarmBoardActions } from './CloudBotSwarmBoard'
import { CloudBotSwarmBoardContainer } from './CloudBotSwarmBoardContainer'
import { BOARDS, SWARM_RUN } from './cloud-bots-board-fixtures'
import { CloudBotRunContainer } from './CloudBotRunContainer'
import {
  FIXTURE_ME,
  FIXTURE_NOW,
  PENDING,
  RUNS,
  installCloudBotsFixtureApi,
  ok
} from './cloud-bots-api-fixtures'

const noop = (): void => {}
const ACTIONS: CloudBotSwarmBoardActions = {
  showFiles: noop,
  openWorkspace: noop,
  canOpenWorkspace: (taskKey) => taskKey === 'ui'
}

type StaleProps = Pick<React.ComponentProps<typeof CloudBotSwarmBoard>, 'failure' | 'onRetry'>

const view = (board: (typeof BOARDS)[keyof typeof BOARDS], stale: StaleProps = {}) => (
  <div className="p-4">
    <CloudBotSwarmBoard board={board} now={FIXTURE_NOW} actions={ACTIONS} {...stale} />
  </div>
)

export const working = defineFixture({ width: 640, render: () => view(BOARDS.working) })

export const blocked = defineFixture({ width: 640, render: () => view(BOARDS.blocked) })

export const waitingMerge = defineFixture({ width: 640, render: () => view(BOARDS.publishing) })

export const planning = defineFixture({ width: 640, render: () => view(BOARDS.planning) })

export const narrow = defineFixture({ width: 380, render: () => view(BOARDS.blocked) })

export const notUpdating = defineFixture({
  width: 640,
  render: () =>
    view(BOARDS.working, {
      failure: { code: 'unreachable', status: null },
      onRetry: noop
    })
})

const container = () => (
  <div className="p-4">
    <CloudBotSwarmBoardContainer
      runId={RUNS.publishing.runId}
      actions={ACTIONS}
      now={FIXTURE_NOW}
    />
  </div>
)

export const loading = defineFixture({
  width: 640,
  setup: () => installCloudBotsFixtureApi({ runBoard: PENDING }),
  render: container
})

export const loadFailed = defineFixture({
  width: 640,
  setup: () =>
    installCloudBotsFixtureApi({
      runBoard: () => ({ ok: false, error: { code: 'unreachable', status: null } })
    }),
  render: container
})

/** A private run's board, to anyone but its creator: nothing of it shows. */
export const unavailable = defineFixture({
  width: 640,
  setup: () =>
    installCloudBotsFixtureApi({
      runBoard: () => ({ ok: false, error: { code: 'not_found', status: 404 } })
    }),
  render: container
})

export const live = defineFixture({
  width: 640,
  setup: () =>
    installCloudBotsFixtureApi({
      // The long poll after the first read never answers, so the frame holds still.
      runBoard: (params) => (params.after === undefined ? ok(BOARDS.working) : PENDING())
    }),
  render: container
})

/** The board in its run view, under the run's Needs-you items and above its task list. */
export const inRun = defineFixture({
  width: 640,
  setup: () =>
    installCloudBotsFixtureApi({
      getRun: () => ok(SWARM_RUN),
      runBoard: (params) => (params.after === undefined ? ok(BOARDS.blocked) : PENDING())
    }),
  render: () => (
    <div className="p-4">
      <CloudBotRunContainer
        runId={SWARM_RUN.runId}
        meUserId={FIXTURE_ME}
        needsYou={[]}
        onNeedsYouChanged={noop}
      />
    </div>
  )
})
