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

const baseRun = CLOUD_BOTS_RUN_WIRE_FIXTURES.RunDetail[0] as Record<string, unknown>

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
