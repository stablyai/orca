// Fixture-only run answers for the cloud bot screens, parsed through the wire. Fixtures only.
import { CLOUD_BOTS_RUN_WIRE_FIXTURES } from '../../../../shared/cloud-bots/cloud-bots-run-wire-fixtures'
import {
  SHA_HEAD,
  T0,
  USER_A,
  USER_B,
  mergeIntent,
  publication,
  runSummary,
  task,
  workspace
} from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import { ListRunsResponse, RunDetail } from '../../../../shared/cloud-bots/cloud-bots-run-wire'

const baseRun = RunDetail.parse(CLOUD_BOTS_RUN_WIRE_FIXTURES.RunDetail[0])

export function fixtureRun(patch: Record<string, unknown> = {}): RunDetail {
  return RunDetail.parse({
    ...baseRun,
    title: 'Fix the flaky retry test',
    me: { capabilities: ['ask', 'inspect', 'operate', 'approve'] },
    ...patch
  })
}

const secondTask = {
  ...task,
  taskKey: 'update-docs',
  title: 'Update the retry docs',
  state: 'running',
  acceptedCommitSha: null,
  result: null,
  settledAt: null
}

export const RUNS = {
  publishing: fixtureRun({
    phase: 'publishing',
    waitReason: null,
    publications: [{ ...publication, state: 'writing', prNumber: null, prUrl: null }]
  }),
  needsYou: fixtureRun({ phase: 'needs_you', waitReason: 'question', publications: [] }),
  /** The PR is open and Orca watches it for follow-ups until the window ends. */
  waitingReview: fixtureRun({
    phase: 'waiting_review',
    waitReason: 'review',
    reviewWindowEndsAt: T0 + 14 * 86_400_000,
    publications: [{ ...publication, trigger: 'auto', prState: 'ready', mergeIntents: [] }]
  }),
  /** Fourteen quiet days: Orca stopped watching, the PR stays open. */
  reviewEnded: fixtureRun({
    phase: 'finished',
    waitReason: null,
    outcome: 'review_window_ended',
    finishedAt: T0 + 15 * 86_400_000
  }),
  /** After a forced handback: the bot rebuilt from the branch; the taker's old disk is kept. */
  rebuiltAfterHandback: fixtureRun({
    phase: 'working',
    waitReason: null,
    publications: [],
    tasks: [{ ...task, state: 'running', acceptedCommitSha: null, result: null }],
    workspaces: [
      {
        ...workspace,
        lastStart: { attemptNo: 2, allocation: 'rebuilt', startSha: SHA_HEAD },
        handbackSaved: [
          {
            sandboxId: 'sbx_old',
            retainUntil: T0 + 7 * 86_400_000,
            writerGeneration: 2,
            dirtyFiles: 3,
            unpushedCommits: 1,
            at: T0,
            userId: USER_A,
            dismissedAt: null
          }
        ]
      }
    ]
  }),
  /** The original disk, kept asleep between follow-ups; one artifact already expired. */
  originalKept: fixtureRun({
    phase: 'finished',
    waitReason: null,
    artifacts: [
      {
        artifactId: 'cbx_0123456789abcdef01234567',
        kind: 'transcript',
        attemptId: null,
        state: 'available',
        retainUntil: T0 + 30 * 86_400_000
      },
      {
        artifactId: 'cbx_1123456789abcdef01234567',
        kind: 'test_log',
        attemptId: null,
        state: 'expired',
        retainUntil: T0 - 86_400_000
      }
    ],
    workspaces: [{ ...workspace, allocation: 'original', diskUntil: T0 + 7 * 86_400_000 }]
  }),
  /** A ready PR with no merge asked for, seen by someone holding `merge`. */
  prOpen: fixtureRun({
    phase: 'finished',
    waitReason: null,
    outcomeSummary: 'Opened PR #12.',
    publications: [{ ...publication, trigger: 'auto', prState: 'ready', mergeIntents: [] }],
    me: { capabilities: ['ask', 'inspect', 'operate', 'merge'] }
  }),
  /** An approval_required bot whose only approver is the requester. */
  noReviewer: fixtureRun({ phase: 'needs_you', waitReason: 'no_reviewer', publications: [] }),
  uncertain: fixtureRun({
    phase: 'needs_you',
    waitReason: 'blocker',
    publications: [{ ...publication, state: 'uncertain', prNumber: null, prUrl: null }]
  }),
  finished: fixtureRun({
    phase: 'finished',
    waitReason: null,
    outcomeSummary: 'Stabilized the retry test and merged it.',
    finishedAt: T0 + 20 * 60_000,
    publications: [
      {
        ...publication,
        trigger: 'auto',
        prState: 'ready',
        mergeIntents: [
          { ...mergeIntent, source: 'standing', state: 'merged', blockers: [], mergeSha: SHA_HEAD }
        ]
      }
    ]
  }),
  waitingMerge: fixtureRun({
    phase: 'waiting_merge',
    waitReason: 'checks',
    publications: [
      {
        ...publication,
        trigger: 'auto',
        prState: 'ready',
        mergeIntents: [{ ...mergeIntent, source: 'standing', state: 'pending', blockers: [] }]
      }
    ]
  }),
  mergeBlocked: fixtureRun({
    phase: 'needs_you',
    waitReason: 'blocker',
    publications: [
      {
        ...publication,
        trigger: 'auto',
        prState: 'ready',
        mergeIntents: [mergeIntent]
      }
    ]
  }),
  deliveryFailed: fixtureRun({
    phase: 'delivery_failed',
    waitReason: null,
    outcomeSummary: 'Opened draft PR #12.',
    finishedAt: T0 + 20 * 60_000
  }),
  working: fixtureRun({
    phase: 'working',
    waitReason: null,
    tasks: [{ ...task, state: 'succeeded' }, secondTask],
    publications: [],
    payer: { kind: 'agent_login', agent: 'claude', holderUserId: USER_B, holderName: 'Riley' }
  }),
  takeoverFencing: fixtureRun({
    phase: 'working',
    waitReason: null,
    publications: [],
    tasks: [{ ...task, state: 'running', acceptedCommitSha: null, result: null }],
    workspaces: [
      {
        ...workspace,
        takeoverState: 'fencing',
        writer: { holder: 'bot', userId: null, generation: 1 }
      }
    ]
  }),
  takeoverActive: fixtureRun({
    phase: 'working',
    waitReason: null,
    publications: [],
    tasks: [{ ...task, state: 'running', acceptedCommitSha: null, result: null }],
    payer: { kind: 'agent_login', agent: 'claude', holderUserId: USER_B, holderName: 'Riley' },
    workspaces: [
      {
        ...workspace,
        takeoverState: 'active',
        writer: { holder: 'human', userId: USER_A, generation: 2 }
      }
    ]
  }),
  failed: fixtureRun({
    phase: 'failed',
    waitReason: null,
    publications: [],
    outcomeSummary: 'The check command failed after two attempts.',
    tasks: [
      { ...task, state: 'failed', acceptedCommitSha: null, result: { tests: { passed: false } } }
    ]
  })
} as const

export const RUN_LIST = ListRunsResponse.parse({
  runs: [
    { ...runSummary, title: 'Fix the flaky retry test', phase: 'needs_you', needsMe: true },
    {
      ...runSummary,
      runId: 'cbr_1123456789abcdef01234567',
      title: 'Bump the payments SDK',
      phase: 'working',
      needsMe: false,
      createdAt: T0 + 20 * 60_000
    },
    {
      ...runSummary,
      runId: 'cbr_2123456789abcdef01234567',
      title: 'Add retries to the webhook client',
      phase: 'finished',
      needsMe: false,
      createdAt: T0 - 3 * 3_600_000
    }
  ],
  nextBefore: null
})
