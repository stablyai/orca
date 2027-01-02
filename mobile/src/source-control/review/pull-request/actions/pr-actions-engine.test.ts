import { expect, it, vi } from 'vitest'
import { CODE_HOST_FAILURE_COPY } from '#shared/source-control/code-host-failure-copy'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import * as haptics from '../../../../platform/haptics/haptics'
import { fetchRerunPRChecks } from '../../github-operations/github-pr-mutations'
import type { GitHubPrMutationOutcome } from '../../github-operations/github-pr-mutation-outcome'
import { createGitLabPrActionMutations } from './gitlab-pr-actions'
import type { PrActionMutations, PrActionsEngineConfig } from './pr-action-mutation-contract'
import { PrActionsEngine } from './pr-actions-engine'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)
const STALE_HEAD_ERROR = CODE_HOST_FAILURE_COPY['github.checksHeadChanged']
const NO_FAILED_CHECKS_ERROR = CODE_HOST_FAILURE_COPY['github.noFailedChecks']

function createConfig(
  overrides: Partial<PrActionsEngineConfig> = {},
  mutationOverrides: Partial<PrActionMutations> = {}
): PrActionsEngineConfig {
  const ok = async (): Promise<GitHubPrMutationOutcome> => ({ ok: true })
  return {
    prNumber: 7,
    prRepo: { owner: 'acme', repo: 'widgets' },
    checksHeadSha: HEAD_A,
    refetch: () => {},
    onChange: () => {},
    mutations: {
      mergePR: ok,
      setPRAutoMerge: ok,
      updatePRState: ok,
      markReadyForReview: ok,
      markDraft: ok,
      requestReviewers: ok,
      removeReviewers: ok,
      rerunChecks: ok,
      ...mutationOverrides
    },
    ...overrides
  }
}

it('clears pure stale-head and legacy no-checks rerun refusals when checks advance while preserving same-head and merge errors', async () => {
  const fake = createFakeRpcClient()
  const cfg = createConfig(
    {},
    {
      rerunChecks: (args) => fetchRerunPRChecks(fake, 'wt-1', args),
      mergePR: async () => ({ ok: false, error: 'Merge conflict' })
    }
  )
  const engine = new PrActionsEngine(cfg)

  const staleHeadRun = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
  fake.requests[0]!.resolve({
    id: '1',
    ok: true,
    result: { ok: false, errorCode: 'github.checksHeadChanged', error: STALE_HEAD_ERROR }
  })
  await staleHeadRun
  expect(engine.error).toBe(STALE_HEAD_ERROR)

  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
  expect(engine.error).toBe(STALE_HEAD_ERROR)

  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
  expect(engine.error).toBeNull()

  // Older hosts return github.noFailedChecks (or only its English message) when the head moved.
  const legacyRun = engine.rerunFailingChecks({ headSha: HEAD_B, expectedHeadSha: HEAD_B })
  fake.requests[1]!.resolve({
    id: '2',
    ok: true,
    result: { ok: false, error: NO_FAILED_CHECKS_ERROR }
  })
  await legacyRun
  expect(engine.error).toBe(NO_FAILED_CHECKS_ERROR)
  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
  expect(engine.error).toBeNull()

  const noRerunnableRun = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
  fake.requests[2]!.resolve({
    id: '3',
    ok: true,
    result: {
      ok: false,
      errorCode: 'github.noRerunnableChecks',
      error: CODE_HOST_FAILURE_COPY['github.noRerunnableChecks']
    }
  })
  await noRerunnableRun
  expect(engine.error).toBe(CODE_HOST_FAILURE_COPY['github.noRerunnableChecks'])
  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
  expect(engine.error).toBeNull()

  await engine.merge('merge', HEAD_B)
  expect(engine.error).toBe('Merge conflict')
  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
  expect(engine.error).toBe('Merge conflict')
})

// Race: checks refresh to commit B (and another action may fail) before a stale-head rerun refusal settles.
it('drops a superseded stale-head rerun refusal without buzzing or clearing a concurrent action error', async () => {
  const errorHaptic = vi.spyOn(haptics, 'triggerError').mockImplementation(() => {})
  try {
    const fake = createFakeRpcClient()
    const cfg = createConfig(
      {},
      {
        rerunChecks: (args) => fetchRerunPRChecks(fake, 'wt-1', args),
        requestReviewers: async () => ({ ok: false, error: 'Reviewer unavailable' })
      }
    )
    const engine = new PrActionsEngine(cfg)

    const pendingRerun = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
    engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
    await engine.requestReviewer('octocat')
    expect(engine.error).toBe('Reviewer unavailable')
    errorHaptic.mockClear()

    fake.requests[0]!.resolve({
      id: '1',
      ok: true,
      result: {
        ok: false,
        errorCode: 'github.checksHeadChanged',
        error: 'Localized stale-head notice'
      }
    })
    await pendingRerun
    expect(engine.error).toBe('Reviewer unavailable')
    expect(errorHaptic).not.toHaveBeenCalled()
  } finally {
    errorHaptic.mockRestore()
  }
})

// Regression: partial check reruns already started runs on commit A, so commit B's refresh must not drop the warning.
it('keeps a GitHub partial rerun warning and error haptic when checks advance before or after settle', async () => {
  const errorHaptic = vi.spyOn(haptics, 'triggerError').mockImplementation(() => {})
  try {
    const partialWarning =
      'Could not rerun checks — This workflow is already running (2 reruns already started)'
    const fake = createFakeRpcClient()
    const cfg = createConfig(
      {},
      {
        rerunChecks: (args) => fetchRerunPRChecks(fake, 'wt-1', args)
      }
    )
    const engine = new PrActionsEngine(cfg)

    // Reply-first: partial rerun warning lands, then commit B's checks refresh.
    const replyFirst = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
    fake.requests[0]!.resolve({
      id: '1',
      ok: true,
      result: { ok: false, error: partialWarning }
    })
    await replyFirst
    expect(engine.error).toBe(partialWarning)
    expect(errorHaptic).toHaveBeenCalledTimes(1)

    engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
    expect(engine.error).toBe(partialWarning)

    // Refresh-first race: commit B's checks arrive before the partial rerun reply returns.
    errorHaptic.mockClear()
    const refreshFirst = engine.rerunFailingChecks({ headSha: HEAD_B, expectedHeadSha: HEAD_B })
    engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
    fake.requests[1]!.resolve({
      id: '2',
      ok: true,
      result: { ok: false, error: partialWarning }
    })
    await refreshFirst
    expect(engine.error).toBe(partialWarning)
    expect(errorHaptic).toHaveBeenCalledTimes(1)

    // Non-stale-head coded failures (e.g., rate limit) also survive head refreshes.
    const rateLimited = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
    fake.requests[2]!.resolve({
      id: '3',
      ok: true,
      result: {
        ok: false,
        errorCode: 'github.rateLimited',
        error: CODE_HOST_FAILURE_COPY['github.rateLimited']
      }
    })
    await rateLimited
    expect(engine.error).toBe(CODE_HOST_FAILURE_COPY['github.rateLimited'])
    engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
    expect(engine.error).toBe(CODE_HOST_FAILURE_COPY['github.rateLimited'])
  } finally {
    errorHaptic.mockRestore()
  }
})

it('keeps a GitLab partial job retry failure when checks advance before or after settle', async () => {
  const errorHaptic = vi.spyOn(haptics, 'triggerError').mockImplementation(() => {})
  try {
    const fake = createFakeRpcClient()
    const mutations = createGitLabPrActionMutations(fake, 'wt-1', {
      projectRef: { host: 'gitlab.com', path: 'acme/widgets' },
      checks: [
        { name: 'test', status: 'completed', conclusion: 'failure', url: null, gitlabJobId: 101 },
        { name: 'lint', status: 'completed', conclusion: 'failure', url: null, gitlabJobId: 102 }
      ],
      reviewers: [],
      readAssignableUsers: () => []
    })
    const cfg = createConfig({ provider: 'gitlab', prRepo: null, mutations })
    const engine = new PrActionsEngine(cfg)

    // Refresh-first race during partial GitLab job retry.
    const refreshFirst = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
    engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
    fake.requests[0]!.resolve({ id: '1', ok: true, result: { ok: true } })
    fake.requests[1]!.resolve({ id: '2', ok: true, result: { ok: false, error: 'Job expired' } })
    await refreshFirst
    expect(engine.error).toBe('Job expired')
    expect(errorHaptic).toHaveBeenCalledTimes(1)

    // Subsequent head change still preserves the partial failure until cleared or superseded by another action.
    engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
    expect(engine.error).toBe('Job expired')
  } finally {
    errorHaptic.mockRestore()
  }
})
