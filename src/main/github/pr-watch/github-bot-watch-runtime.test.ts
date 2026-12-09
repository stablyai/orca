import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { PR_WATCH_EVENTS, type GitHubPRWatch } from '../../../shared/automation-github-pr-watch'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { AutomationService } from '../../automations/automation-service'
import { NO_CLOUD_TRIGGERS } from '../../automations/bot-trigger-people'
import { AGENT_HOME, bot } from '../../automations/automation-launch.test-fixture'
import { GitHubAppRepositoryNotFoundError } from '../../connector-cloud/connector-ref-resolution'
import { connectorTriggers } from '../../connector-cloud/connector-triggers'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { RuntimeAutomationController } from '../../runtime/integrations/automations/runtime-automation-controller'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { bindGitHubPRWatchesToAutomations } from './github-bot-watch-runtime'
import { githubPRWatchEvent } from './github-bot-watch-event'
import { latestActionsRuns } from '../client/check/pr-check-superseded-runs'
import { armGitHubPRWatch, observeGitHubPRWatch } from './github-bot-watch-read'

vi.mock('./github-bot-watch-read', () => ({
  armGitHubPRWatch: vi.fn(),
  observeGitHubPRWatch: vi.fn()
}))

it('reconciles a saved upstream wait after restart and spends it only once', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-pr-wait-'))
  const subject = 'example/project#12'
  const now = Date.UTC(2030, 0, 1, 12)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  const watch: GitHubPRWatch = {
    subject,
    account: 'contributor',
    armedAt: now,
    repositoryId: 'repository-1',
    pullRequestId: 'pull-12',
    baseline: { head: 'a'.repeat(40), state: 'OPEN', conflict: false, ci: 'first', recent: [] }
  }
  let service: AutomationService | undefined
  try {
    const original = createStore()
    original.saveBot({ ...bot, github: { removedInstallationIds: [] } })
    const controller = new RuntimeAutomationController(original, {
      showRepo: async () => {
        throw new Error('No repository registered')
      },
      showManagedWorktree: async () => {
        throw new Error('No worktree open')
      }
    })
    controller.placeRefs = () => async () => {
      throw new GitHubAppRepositoryNotFoundError('App cannot see this repository')
    }
    controller.cloudTriggers = () => ({ ...NO_CLOUD_TRIGGERS, github2: true })
    vi.mocked(armGitHubPRWatch).mockResolvedValue(watch)
    const runtimeFields = {
      getRuntimeId: () => 'test-runtime',
      createAutomation: controller.create.bind(controller)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The dispatcher reads the runtime ID and the create method delegates to the real controller.
    const runtime = runtimeFields as unknown as OrcaRuntimeService
    const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
    const params = {
      name: 'PR 12',
      prompt: 'Read the new feedback',
      agentId: bot.agent,
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' },
      ...EVENT_ONLY_SCHEDULE,
      once: { by: now + 120_000 },
      githubPRWatchSubject: 'Example/Project#12',
      on: ([...PR_WATCH_EVENTS, 'ci_passed', 'ci_failed'] as const).map((event, index) => ({
        id: `rule-${index}`,
        source: 'github' as const,
        event,
        subject: 'Example/Project#12'
      }))
    }
    const create = (on: typeof params.on) =>
      dispatcher.dispatch({
        id: 'watch',
        authToken: 'test',
        method: 'automation.create',
        params: { ...params, on }
      })
    const unrelated = params.on.map((rule) =>
      rule.event === 'review' ? { ...rule, subject: 'Example/Project#13' } : rule
    )
    expect(await create(unrelated)).toMatchObject({
      ok: false,
      error: {
        message: 'Only the native one-shot watch-pr rules can use the local GitHub fallback.'
      }
    })
    expect(original.listAutomations()).toEqual([])
    expect(await create(params.on)).toMatchObject({
      ok: true,
      result: {
        automation: {
          on: expect.arrayContaining([{ id: 'rule-3', source: 'github', event: 'review', subject }])
        }
      }
    })
    const pending = original.listAutomations()[0]!
    expect(connectorTriggers([pending])).toEqual([])
    await expect(controller.update(pending.id, { once: {} })).rejects.toThrow(
      'A local watch-pr needs a deadline'
    )
    const extended = await controller.update(pending.id, { once: { by: now + 180_000 } })
    expect(extended.once?.by).toBe(now + 180_000)
    await closeTestStores()

    const reopened = createStore()
    vi.spyOn(reopened, 'getFolderWorkspaces').mockReturnValue([AGENT_HOME])
    const sent: string[] = []
    service = new AutomationService(reopened, {
      botDispatcher: async ({ run }) => {
        sent.push(run.event?.key ?? 'deadline')
        return {
          sessionKind: 'chat',
          chatSessionId: 'home-chat',
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
          terminalSessionId: null,
          completion: Promise.resolve({ status: 'completed' })
        }
      }
    })
    controller.setService(service)
    bindGitHubPRWatchesToAutomations(
      service,
      reopened,
      () => true,
      controller.runForEvent.bind(controller)
    )
    const skippedRun = reopened.createAutomationRun(pending, now + 1000, 'event', {
      triggerId: 'rule-3',
      source: 'github',
      event: 'review',
      key: 'host-pr:pull-12:review:11',
      subject,
      occurredAt: now + 1000
    })
    reopened.updateAutomationRun({ runId: skippedRun.id, status: 'skipped_unavailable' })
    const newReview = {
      repositoryId: 'repository-1',
      pullRequestId: 'pull-12',
      snapshot: watch.baseline,
      discussion: [
        { kind: 'review' as const, key: 'review:11', actor: 'review-bot', at: now + 1000 },
        { kind: 'review' as const, key: 'review:13', actor: 'review-bot', at: now + 1000 }
      ],
      conclusion: null
    }
    vi.mocked(observeGitHubPRWatch).mockResolvedValue(newReview)
    vi.setSystemTime(now + 2000)
    service.onTick?.()
    await vi.waitFor(() =>
      expect(
        reopened.listAutomationRuns(pending.id).filter((run) => run.id !== skippedRun.id)
      ).toMatchObject([
        { status: 'completed', trigger: 'event', event: { key: 'host-pr:pull-12:review:13' } }
      ])
    )
    expect(sent).toEqual(['host-pr:pull-12:review:13'])
    const [run] = reopened.listAutomationRuns(pending.id)
    expect(
      await service.runForEvent(pending.id, { ...run!.event!, key: 'host-pr:pull-12:review:14' })
    ).toBeNull()
  } finally {
    service?.stop()
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  }
})

it('uses the newest run per workflow and event without dropping independent approvals', () => {
  const { runs, supersededSuites } = latestActionsRuns([
    { id: 32, workflow_id: 1, event: 'pull_request', check_suite_id: 42, conclusion: 'success' },
    { id: 30, workflow_id: 1, event: 'pull_request', check_suite_id: 40, conclusion: 'failure' },
    {
      id: 31,
      workflow_id: 2,
      event: 'pull_request',
      check_suite_id: 41,
      conclusion: 'action_required'
    },
    { id: 29, workflow_id: 1, event: 'push', check_suite_id: 39, conclusion: 'success' }
  ])
  expect(runs.map(({ id }) => id)).toEqual([32, 31, 29])
  expect([...supersededSuites]).toEqual([40])
})

it('does not carry a known conflict forward after the PR moves to a different head', () => {
  const now = Date.UTC(2030, 0, 1, 12)
  const subject = 'example/project#12'
  const baseline = {
    head: 'a'.repeat(40),
    state: 'OPEN' as const,
    conflict: true,
    ci: 'first',
    recent: []
  }
  const watch: GitHubPRWatch = {
    subject,
    account: 'contributor',
    armedAt: now,
    repositoryId: 'repository-1',
    pullRequestId: 'pull-12',
    baseline
  }
  const automation = {
    on: [{ id: 'conflict', source: 'github' as const, event: 'pr_conflicted' as const, subject }],
    createdAt: now,
    missedRunGraceMinutes: 15
  }
  const observation = {
    repositoryId: watch.repositoryId,
    pullRequestId: watch.pullRequestId,
    snapshot: baseline,
    discussion: [],
    conclusion: null
  }
  expect(githubPRWatchEvent(automation, watch, observation, now)).toBeNull()
  expect(
    githubPRWatchEvent(
      automation,
      watch,
      {
        ...observation,
        snapshot: { ...baseline, head: 'b'.repeat(40) }
      },
      now
    )?.event
  ).toBe('pr_conflicted')
})
