// Fixture-only swarm boards, parsed through the C1 wire so a fixture can't show a shape the server
// can't send. Imported by fixtures only.
import { RunBoard } from '../../../../shared/cloud-bots/cloud-bots-board-wire'
import {
  RUN,
  SHA_HEAD,
  T0,
  USER_A,
  WORKSPACE,
  mergeIntent,
  publication,
  task as sampleTask,
  workspace as sampleWorkspace
} from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import { fixtureRun } from './cloud-bots-run-fixtures'

const SHA_API = 'a1b2c3d4'.padEnd(40, '0')
const SHA_UI = 'b7e9f012'.padEnd(40, '0')
const SHA_DOCS = 'c4d5e6f7'.padEnd(40, '0')
const MIN = 60_000

const api = {
  taskKey: 'api',
  title: 'Add the refund endpoint',
  kind: 'code',
  dependsOn: [],
  startFrom: 'base',
  state: 'running',
  workspaceId: WORKSPACE,
  attempt: { no: 1, state: 'running', startedAt: T0 + 14 * MIN }
}
const ui = {
  taskKey: 'ui',
  title: 'Refund button on the order page',
  kind: 'code',
  dependsOn: [],
  startFrom: 'base',
  state: 'running',
  workspaceId: 'cbw_1123456789abcdef01234567',
  attempt: { no: 1, state: 'provisioning', startedAt: T0 + 28 * MIN }
}
const docs = {
  taskKey: 'docs',
  title: 'Document the refund flow',
  kind: 'code',
  dependsOn: ['api'],
  startFrom: { task: 'api' },
  state: 'planned',
  blockedReason: 'waiting on api'
}
const integrate = {
  taskKey: 'integrate',
  title: 'Combine and verify',
  kind: 'integration',
  dependsOn: ['api', 'ui', 'docs'],
  startFrom: { task: 'api' },
  state: 'planned'
}

const board = (patch: Record<string, unknown>) =>
  RunBoard.parse({
    version: 8,
    phase: 'working',
    caps: { maxConcurrentWorkers: 2, active: 2, queued: 1 },
    tasks: [api, ui, docs, integrate],
    integration: { taskKey: 'integrate', state: 'planned' },
    publication: null,
    merge: null,
    ...patch
  })

export const BOARDS = {
  working: board({}),
  blocked: board({
    phase: 'needs_you',
    caps: { maxConcurrentWorkers: 2, active: 1, queued: 0 },
    tasks: [
      {
        ...api,
        state: 'succeeded',
        acceptedCommitSha: SHA_API,
        attempt: {
          no: 1,
          state: 'succeeded',
          startedAt: T0 + 2 * MIN,
          endedAt: T0 + 19 * MIN
        }
      },
      {
        ...ui,
        state: 'blocked',
        blockedReason: 'the checks failed',
        attempt: { no: 2, state: 'failed', startedAt: T0 + 20 * MIN, endedAt: T0 + 26 * MIN }
      },
      {
        ...docs,
        state: 'running',
        blockedReason: null,
        attempt: { no: 1, state: 'running', startedAt: T0 + 21 * MIN }
      },
      { ...integrate, blockedReason: 'ui blocked' }
    ]
  }),
  publishing: board({
    phase: 'waiting_merge',
    caps: { maxConcurrentWorkers: 2, active: 0, queued: 0 },
    tasks: [
      { ...api, state: 'succeeded', acceptedCommitSha: SHA_API, attempt: null },
      { ...ui, state: 'succeeded', acceptedCommitSha: SHA_UI, attempt: null },
      {
        ...docs,
        state: 'succeeded',
        blockedReason: null,
        acceptedCommitSha: SHA_DOCS,
        attempt: null
      },
      {
        ...integrate,
        state: 'succeeded',
        acceptedCommitSha: SHA_HEAD,
        attempt: { no: 1, state: 'succeeded', startedAt: T0 + 22 * MIN, endedAt: T0 + 27 * MIN }
      }
    ],
    integration: { taskKey: 'integrate', state: 'succeeded' },
    publication: { ...publication, taskKey: 'integrate', trigger: 'auto' },
    merge: { ...mergeIntent, state: 'pending', blockers: [] }
  }),
  planning: board({
    phase: 'working',
    caps: { maxConcurrentWorkers: 2, active: 0, queued: 0 },
    tasks: [],
    integration: null
  }),
  /** A run that never split: the board shows nothing, the task list says enough. */
  single: board({ tasks: [api], integration: null })
}

/** The run behind BOARDS.blocked: the requester took over the blocked task. */
export const SWARM_RUN = fixtureRun({
  phase: 'needs_you',
  waitReason: 'question',
  title: 'Let support refund orders',
  publications: [],
  tasks: BOARDS.blocked.tasks.map((entry) => ({
    ...sampleTask,
    taskKey: entry.taskKey,
    title: entry.title,
    kind: entry.kind,
    dependsOn: entry.dependsOn,
    state: entry.state,
    currentAttemptNo: entry.attempt?.no ?? 0,
    acceptedCommitSha: entry.acceptedCommitSha ?? null,
    result: null,
    settledAt: null
  })),
  workspaces: [
    {
      ...sampleWorkspace,
      workspaceId: 'cbw_1123456789abcdef01234567',
      taskKey: 'ui',
      workRef: `refs/heads/orca-bot-wip/${RUN}/ui`,
      publishedRef: `refs/heads/orca/bot/${RUN}/ui`,
      writer: { holder: 'human', userId: USER_A, generation: 2 },
      takeoverState: 'active'
    }
  ]
})
