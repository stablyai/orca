// Fixture-only C1 answers for the cloud bot screens, built from the wire's own samples and parsed
// through the wire, so a fixture can't show a shape the server can't send. Imported by fixtures only.
import {
  BOT,
  DIFF,
  RUN,
  SHA_BASE,
  SHA_HEAD,
  T0,
  USER_A,
  approval,
  bot,
  holder,
  me,
  policyView,
  publication,
  review
} from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import {
  GetBotResponse,
  GetSetupChecksResponse
} from '../../../../shared/cloud-bots/cloud-bots-wire'
import {
  NeedsYouItem,
  type ApprovalView
} from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { ReviewDiffResponse } from '../../../../shared/cloud-bots/cloud-bots-inspect-wire'
import { ListRepoOptionsResponse } from '../../../../shared/cloud-bots-ipc/cloud-bots-repo-options'
import type {
  CloudBotsOp,
  CloudBotsParams,
  CloudBotsResult,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { CloudBotsApi } from '../../../../preload/api/cloud-bots-bridge'

export const FIXTURE_NOW = T0 + 30 * 60_000
export const FIXTURE_ME = USER_A

const question: ApprovalView = {
  ...approval,
  approvalId: 'cbp_1123456789abcdef01234567',
  kind: 'question',
  prompt: 'Should the retry test keep the 5 s timeout, or use the new 2 s default?',
  binding: null
} as ApprovalView

export const NEEDS_YOU = [
  NeedsYouItem.parse({
    kind: 'question',
    botId: BOT,
    runId: RUN,
    title: 'Question about the retry timeout',
    createdAt: T0,
    approval: question,
    actions: ['answer']
  }),
  NeedsYouItem.parse({
    kind: 'review',
    botId: BOT,
    runId: RUN,
    title: 'Approve the PR for “Fix the retry test”',
    createdAt: T0,
    approval,
    actions: ['approve', 'reject']
  }),
  NeedsYouItem.parse({
    kind: 'merge_blocked',
    botId: BOT,
    runId: RUN,
    title: 'PR #12 can’t merge: checks failed on main',
    createdAt: T0,
    publication: { ...publication, merge: { mode: 'when_green', state: 'merge_blocked' } },
    actions: []
  }),
  NeedsYouItem.parse({
    kind: 'uncertain_publication',
    botId: BOT,
    runId: RUN,
    title: 'Unknown whether the PR for “Fix the retry test” opened',
    createdAt: T0,
    publication: { ...publication, state: 'uncertain' },
    actions: ['check_again']
  }),
  NeedsYouItem.parse({
    kind: 'agent_login_needed',
    botId: BOT,
    runId: RUN,
    title: 'Payments bot needs a new agent login',
    createdAt: T0,
    actions: ['use_my_login', 'ask_member']
  })
]

export const REVIEW_DIFF = ReviewDiffResponse.parse({
  reviewId: 'rev_1',
  baseSha: SHA_BASE,
  headSha: SHA_HEAD,
  diffSha256: DIFF,
  filesChanged: 2,
  files: [
    {
      path: 'test/retry.test.ts',
      status: 'modified',
      additions: 4,
      deletions: 2,
      patch:
        "@@ -12,8 +12,10 @@ describe('retry', () => {\n-  it('retries after 5s', async () => {\n-    await sleep(5000)\n+  it('retries after the backoff', async () => {\n+    vi.useFakeTimers()\n+    const done = retry(call)\n+    await vi.advanceTimersByTimeAsync(5000)\n     expect(call).toHaveBeenCalledTimes(2)"
    },
    {
      path: 'src/retry.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -3,7 +3,7 @@\n-export const BACKOFF_MS = 5_000\n+export const BACKOFF_MS = 5000'
    }
  ]
})

export const STALE_DIFF = { ...REVIEW_DIFF, headSha: '3'.repeat(40), diffSha256: 'b'.repeat(64) }

export const BOT_DETAIL = GetBotResponse.parse({
  bot,
  policy: {
    ...policyView,
    publish: {
      ...policyView.publish,
      mode: 'auto',
      approverMustDiffer: false
    }
  },
  grants: [],
  grantsEtag: 'etag_1',
  routes: [],
  review,
  agentLogin: { holder, invitation: null },
  effective: { botRunsOn: 'orca_cloud', workersRunOn: 'orca_cloud', reach: [] },
  me: { capabilities: ['ask', 'inspect', 'operate', 'approve', 'configure'] }
})

export const CHECKS = {
  running: GetSetupChecksResponse.parse({
    state: 'running',
    steps: [
      { id: 'repo_access', state: 'passed', retryable: false },
      { id: 'exact_ref', state: 'passed', retryable: false },
      { id: 'environment', state: 'running', retryable: true },
      { id: 'agent_login', state: 'pending', retryable: true },
      { id: 'capacity', state: 'pending', retryable: true }
    ]
  }),
  noReviewer: GetSetupChecksResponse.parse({
    state: 'failed',
    steps: [
      { id: 'repo_access', state: 'passed', retryable: false },
      { id: 'exact_ref', state: 'passed', retryable: false },
      { id: 'environment', state: 'passed', retryable: true },
      {
        id: 'agent_login',
        state: 'passed',
        output: 'Runs on Alex’s Claude login',
        retryable: true
      },
      {
        id: 'reviewer',
        state: 'failed',
        output: 'Only Alex can approve, and Alex asks this bot for work.',
        fixHint:
          'Give a teammate who doesn’t ask this bot the Approve permission, or turn off “Require a different approver”.',
        retryable: true
      }
    ]
  }),
  mergePolicy: GetSetupChecksResponse.parse({
    state: 'failed',
    steps: [
      { id: 'repo_access', state: 'passed', retryable: false },
      { id: 'agent_login', state: 'passed', retryable: true },
      {
        id: 'merge_policy',
        state: 'failed',
        output: 'main has no required status check.',
        fixHint: 'Needs branch protection with a required check on main.',
        retryable: true
      }
    ]
  })
}

export const REPO_OPTIONS = ListRepoOptionsResponse.parse({
  repos: [
    {
      githubRepoId: 4242,
      fullName: 'acme/payments',
      installationId: 77,
      defaultBranch: 'main',
      environments: [
        {
          environmentId: 'env_abc',
          name: 'payments',
          activeBuildId: 'bld_1',
          machineSize: 'standard',
          hasSecrets: false
        },
        {
          environmentId: 'env_sec',
          name: 'payments-staging',
          activeBuildId: 'bld_2',
          machineSize: 'standard',
          hasSecrets: true
        }
      ]
    },
    {
      githubRepoId: 4343,
      fullName: 'acme/web',
      installationId: 77,
      defaultBranch: 'main',
      environments: []
    }
  ],
  installUrl: 'https://github.com/apps/orca/installations/new'
})

type Handler<K extends CloudBotsOp> = (
  params: CloudBotsParams<K>
) => CloudBotsResult<CloudBotsValue<K>> | Promise<CloudBotsResult<CloudBotsValue<K>>>
export type CloudBotsFixtureHandlers = { [K in CloudBotsOp]?: Handler<K> }

/** Never answers: the loading state. */
export const PENDING = (): Promise<never> => new Promise(() => {})

/** `window.api.cloudBots` for a fixture: listed ops answer, the rest say unreachable. */
export function installCloudBotsFixtureApi(handlers: CloudBotsFixtureHandlers): void {
  const api: CloudBotsApi = {
    status: async () => ({ state: 'create', userId: FIXTURE_ME, orgId: 'org_1' }),
    call: async (op, params) => {
      const handler = handlers[op] as Handler<typeof op> | undefined
      return handler ? handler(params) : { ok: false, error: { code: 'unreachable', status: null } }
    }
  }
  window.api.cloudBots = api
}

export const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })
export { me }

/** This member's Claude login for Orca Cloud, as Cloud agent sign-ins reads it. */
export function installCloudAgentLoginFixture(state: 'active' | 'none' | 'expired'): void {
  const credential = { state }
  const api = window.api as unknown as Record<string, unknown>
  api.orcaCloudAgents = {
    ...(api.orcaCloudAgents as object | undefined),
    status: async () => ({
      ok: true,
      value: {
        credentials: {
          claude: credential,
          codex: { state: 'none' },
          providerEnabled: { claude: true, codex: true }
        },
        sources: { defaults: {}, coveredByKey: { claude: false, codex: false } }
      }
    })
  }
}

export { RUNS, RUN_LIST, fixtureRun } from './cloud-bots-fixture-runs'
