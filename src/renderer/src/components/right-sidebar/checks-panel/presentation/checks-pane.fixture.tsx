import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { ChecksPane } from './checks-pane'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const REVIEW: HostedReviewInfo = {
  provider: 'github',
  number: 12345,
  title: 'Fixture pull request',
  state: 'open',
  url: 'https://example.com/pull/12345',
  status: 'failure',
  updatedAt: '2026-01-05T10:00:00Z',
  mergeable: 'MERGEABLE'
}
const SUMMARY_ONLY: HostedReviewInfo = {
  ...REVIEW,
  provider: 'bitbucket',
  checksSummary: { state: 'failure', total: 40, passed: 36, failed: 2, pending: 2, neutral: 0 }
}
const DETAILS: PRCheckRunDetails = {
  name: 'build-and-test / matrix-linux-arm64-node-20 (shard 4 of 40)',
  status: 'completed',
  conclusion: 'failure',
  url: 'https://example.com/checks/4',
  detailsUrl: null,
  startedAt: '2026-01-05T10:00:00Z',
  completedAt: '2026-01-05T10:11:39Z',
  title: null,
  summary: null,
  text: null,
  annotations: [],
  jobs: [
    {
      id: 1,
      name: 'matrix-linux-arm64-node-20',
      status: 'completed',
      conclusion: 'failure',
      startedAt: null,
      completedAt: null,
      url: null,
      logTail:
        'FAIL src/settings/save.test.ts\n  expected 2 field errors\n  received 1\nTests: 1 failed, 418 passed',
      steps: [
        {
          name: 'Run unit tests',
          status: 'completed',
          conclusion: 'failure',
          startedAt: null,
          completedAt: null
        }
      ]
    }
  ]
}

const shard = (
  index: number,
  target: string,
  conclusion: PRCheckDetail['conclusion'] = 'success'
): PRCheckDetail => ({
  name: `build-and-test / matrix-${target} (shard ${index} of 40)`,
  status: conclusion === 'pending' ? 'in_progress' : 'completed',
  conclusion,
  url: `https://example.com/checks/${index}`,
  checkRunId: index,
  startedAt:
    conclusion === 'pending'
      ? new Date(Date.now() - 6 * 60_000).toISOString()
      : '2026-01-05T10:00:00Z',
  completedAt:
    conclusion === 'pending'
      ? undefined
      : `2026-01-05T10:${String(7 + (index % 40)).padStart(2, '0')}:39Z`
})
const PASSED = Array.from({ length: 36 }, (_, index) =>
  shard(index + 5, `${['linux', 'macos', 'windows'][index % 3]}-node-${20 + (index % 3)}`)
)
const MIXED = [
  ...PASSED,
  shard(41, 'macos-node-18', 'skipped'),
  { ...shard(8, 'linux-arm64-node-21', 'pending'), checkRunId: 101 },
  shard(42, 'windows-node-18', 'cancelled'),
  shard(4, 'linux-arm64-node-20', 'failure'),
  { ...shard(43, '', 'action_required'), name: 'deploy-preview' },
  { ...shard(12, 'linux-arm64-node-22', 'failure'), checkRunId: 102 },
  { ...shard(9, 'linux-node-22', 'pending'), checkRunId: 103 }
]

type State = Partial<React.ComponentProps<typeof ChecksPane>>
type Interact = ComponentFixture['interact']

const at = (width: number, state: State = {}, interact?: Interact): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    interact,
    render: () => (
      <div className="bg-sidebar">
        <ChecksPane
          review={REVIEW}
          checks={MIXED}
          checksRead
          checksLoading={false}
          checkDetailsContextKey="fixture"
          worktreeId="fixture-worktree"
          onLoadCheckDetails={() => Promise.resolve(DETAILS)}
          onRerun={() => new Promise(() => {})}
          onRetry={() => {}}
          {...state}
        />
      </div>
    )
  })

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400))
const rows = (frame: HTMLElement): HTMLElement[] => [
  ...frame.querySelectorAll<HTMLElement>('button[aria-expanded]')
]
const openPassed: Interact = async (frame) => {
  rows(frame).at(-1)?.click()
  await settle()
}
const openFirst: Interact = async (frame) => {
  rows(frame)[0]?.click()
  await settle()
}
// Keyboard focus shows the same actions as hover.
const focusFirst: Interact = async (frame) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  const visibly = { preventScroll: true, focusVisible: true }
  rows(frame)[0]?.focus(visibly)
  await settle()
}

const PASSING = { checks: PASSED }
const EMPTY = { checks: [] }
const LOADING = { ...EMPTY, checksRead: false, checksLoading: true }
const FAILED = { ...EMPTY, checksError: 'GitHub rate limit reached. Try again in 12 minutes.' }
const REFRESH_FAILED = { checksError: FAILED.checksError }
const SUMMARY = { review: SUMMARY_ONLY }
const named = (name: string, index = 0): PRCheckDetail => ({
  ...shard(index + 1, '', 'failure'),
  name
})
const SINGLE = { checks: [named('CI')] }
const SHORT = { checks: ['CI', 'Build', 'WINDOWS BUILD'].map(named) }
const PIPELINE_ALONE = {
  review: { ...REVIEW, provider: 'gitlab' as const },
  checks: [],
  pipelineCheck: named('Pipeline #123456')
}
const PIPELINE = { ...PIPELINE_ALONE, checks: ['lint', 'test'].map(named) }

export const mixed220 = at(220)
export const mixed260 = at(260)
export const mixed350 = at(350)
export const mixed420 = at(420)
export const mixed800 = at(800)
export const passedOpen220 = at(220, {}, openPassed)
export const passedOpen260 = at(260, {}, openPassed)
export const passedOpen350 = at(350, {}, openPassed)
export const passedOpen420 = at(420, {}, openPassed)
export const passedOpen800 = at(800, {}, openPassed)
export const passing220 = at(220, PASSING)
export const passing260 = at(260, PASSING)
export const passing350 = at(350, PASSING)
export const passing420 = at(420, PASSING)
export const passing800 = at(800, PASSING)
export const actions220 = at(220, {}, focusFirst)
export const actions260 = at(260, {}, focusFirst)
export const actions350 = at(350, {}, focusFirst)
export const actions420 = at(420, {}, focusFirst)
export const actions800 = at(800, {}, focusFirst)
export const details220 = at(220, {}, openFirst)
export const details260 = at(260, {}, openFirst)
export const details350 = at(350, {}, openFirst)
export const details420 = at(420, {}, openFirst)
export const details800 = at(800, {}, openFirst)
export const empty220 = at(220, EMPTY)
export const empty260 = at(260, EMPTY)
export const empty350 = at(350, EMPTY)
export const empty420 = at(420, EMPTY)
export const empty800 = at(800, EMPTY)
export const loading220 = at(220, LOADING)
export const loading260 = at(260, LOADING)
export const loading350 = at(350, LOADING)
export const loading420 = at(420, LOADING)
export const loading800 = at(800, LOADING)
export const failed220 = at(220, FAILED)
export const failed260 = at(260, FAILED)
export const failed350 = at(350, FAILED)
export const failed420 = at(420, FAILED)
export const failed800 = at(800, FAILED)
export const refreshFailed350 = at(350, REFRESH_FAILED)
export const summaryOnly220 = at(220, SUMMARY)
export const summaryOnly260 = at(260, SUMMARY)
export const summaryOnly350 = at(350, SUMMARY)
export const summaryOnly420 = at(420, SUMMARY)
export const summaryOnly800 = at(800, SUMMARY)
export const single220 = at(220, SINGLE)
export const single350 = at(350, SINGLE)
export const single800 = at(800, SINGLE)
export const short220 = at(220, SHORT)
export const short350 = at(350, SHORT)
export const short800 = at(800, SHORT)
export const pipeline220 = at(220, PIPELINE)
export const pipeline350 = at(350, PIPELINE)
export const pipeline800 = at(800, PIPELINE)
export const pipelineAlone220 = at(220, PIPELINE_ALONE)
export const pipelineAlone350 = at(350, PIPELINE_ALONE)
export const pipelineAlone800 = at(800, PIPELINE_ALONE)
