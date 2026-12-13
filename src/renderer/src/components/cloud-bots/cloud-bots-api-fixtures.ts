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
  mergeIntent,
  bot,
  holder,
  me,
  policyView,
  publication
} from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import {
  GetBotResponse,
  GetSetupChecksResponse
} from '../../../../shared/cloud-bots/cloud-bots-wire'
import {
  ApprovalView,
  NeedsYouItem
} from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { ReviewDiffResponse } from '../../../../shared/cloud-bots/cloud-bots-inspect-wire'
import { ListRepoOptionsResponse } from '../../../../shared/cloud-bots/cloud-bots-board-wire'
import type {
  RendererCloudBotsOp,
  CloudBotsParams,
  CloudBotsResult,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { CloudBotsApi } from '../../../../preload/api/cloud-bots-bridge'

export const FIXTURE_NOW = T0 + 30 * 60_000
export const FIXTURE_ME = USER_A

const question = ApprovalView.parse({
  ...approval,
  approvalId: 'cbp_1123456789abcdef01234567',
  kind: 'question',
  prompt: 'Should the retry test keep the 5 s timeout, or use the new 2 s default?',
  binding: null
})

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
    publication: { ...publication, mergeIntents: [mergeIntent] },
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
    kind: 'handback_saved',
    botId: BOT,
    runId: RUN,
    workspaceId: 'cbw_0123456789abcdef01234567',
    title: 'Your old workspace is kept read-only until Nov 29. Open it to recover unpushed work.',
    createdAt: T0,
    saved: { sandboxId: 'sbx_old', retainUntil: T0 + 7 * 86_400_000, dirtyFiles: 3 },
    actions: ['open_saved_work', 'dismiss']
  }),
  NeedsYouItem.parse({
    kind: 'agent_login_needed',
    botId: BOT,
    runId: RUN,
    title: 'Payments bot needs a new agent login',
    createdAt: T0,
    actions: ['use_my_login', 'ask_member']
  }),
  NeedsYouItem.parse({
    kind: 'slack_grant_needed',
    botId: BOT,
    slackTeamId: 'T02LABS',
    title: 'Slack setup needs a new connection from a current member',
    createdAt: T0,
    actions: ['open_settings']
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
      requireDifferentApprover: false
    }
  },
  grants: [],
  grantsEtag: 'etag_1',
  routes: [],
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
  loginFailed: GetSetupChecksResponse.parse({
    state: 'failed',
    steps: [
      { id: 'repo_access', state: 'passed', retryable: false },
      { id: 'exact_ref', state: 'passed', retryable: false },
      { id: 'environment', state: 'passed', retryable: true },
      {
        id: 'agent_login',
        state: 'failed',
        output: 'Alex’s Claude login for Orca Cloud has expired.',
        fixHint: 'Sign in to Claude again in Settings → Agent accounts → Orca Cloud.',
        retryable: true
      },
      { id: 'capacity', state: 'skipped', retryable: true }
    ],
    baseline: {
      pinnedSha: SHA_HEAD,
      imageRevision: 'img_2026_11_20',
      environmentBuildId: 'bld_1',
      toolVersions: { claude: '2.4.1', git: '2.47.0' }
    }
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
          hasSecrets: true,
          secretNames: ['NPM_TOKEN']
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

type Handler<K extends RendererCloudBotsOp> = (
  params: CloudBotsParams<K>
) => CloudBotsResult<CloudBotsValue<K>> | Promise<CloudBotsResult<CloudBotsValue<K>>>
export type CloudBotsFixtureHandlers = { [K in RendererCloudBotsOp]?: Handler<K> }

/** Never answers: the loading state. */
export const PENDING = (): Promise<never> => new Promise(() => {})

/** `window.api.cloudBots` for a fixture: listed ops answer, the rest say unreachable. */
export function installCloudBotsFixtureApi(
  handlers: CloudBotsFixtureHandlers,
  /** Beyond the default features, e.g. `schedules` for the Schedules group. */
  extraFeatures: readonly string[] = []
): void {
  const api: CloudBotsApi = {
    onTakeoverEnded: () => () => {},
    cancel: async () => {},
    // A connector that serves grants, so fixtures show the Project secrets switches.
    features: async () => ['registry', 'grants', 'secret-grants', ...extraFeatures],
    openWorkspace: async () => ({ ok: false, error: { code: 'takeover_not_active', status: 403 } }),
    call: async (op, params) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers is keyed by op, so handlers[op] is that op's handler; TS can't index a mapped type with a generic key.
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
  const current = window.api.orcaCloudAgents
  if (!current) {
    return
  }
  window.api.orcaCloudAgents = {
    ...current,
    status: async () => ({
      ok: true,
      value: {
        credentials: {
          claude: { state },
          codex: { state: 'none' },
          providerEnabled: { claude: true, codex: true }
        },
        sources: { defaults: {}, coveredByKey: { claude: false, codex: false } }
      }
    })
  }
}

export { RUNS, RUN_LIST, fixtureRun } from './cloud-bots-run-fixtures'
