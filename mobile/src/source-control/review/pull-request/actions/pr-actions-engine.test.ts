import { expect, it, vi } from 'vitest'
import type { GitHubPrMutationOutcome } from '../../github-operations/github-pr-mutation-outcome'
import type { PrActionMutations, PrActionsEngineConfig } from './pr-action-mutation-contract'
import { PrActionsEngine } from './pr-actions-engine'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)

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

it('clears a rerun error when checks advance to a newer commit while preserving same-head and merge errors', async () => {
  const staleError =
    'The pull request updated to a newer commit. Review the latest checks before rerunning.'
  const cfg = createConfig(
    {},
    {
      rerunChecks: async () => ({ ok: false, error: staleError }),
      mergePR: async () => ({ ok: false, error: 'Merge conflict' })
    }
  )
  const engine = new PrActionsEngine(cfg)

  await engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
  expect(engine.error).toBe(staleError)

  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
  expect(engine.error).toBe(staleError)

  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
  expect(engine.error).toBeNull()

  await engine.merge('merge', HEAD_B)
  expect(engine.error).toBe('Merge conflict')
  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_A })
  expect(engine.error).toBe('Merge conflict')
})

// Race: checks refresh to commit B (and another action may fail) before an older rerun RPC settles.
it('drops a superseded rerun error without clearing a concurrent action error', async () => {
  let resolveRerun!: (outcome: GitHubPrMutationOutcome) => void
  const cfg = createConfig(
    {},
    {
      rerunChecks: () =>
        new Promise((resolve) => {
          resolveRerun = resolve
        }),
      requestReviewers: async () => ({ ok: false, error: 'Reviewer unavailable' })
    }
  )
  const engine = new PrActionsEngine(cfg)

  const pendingRerun = engine.rerunFailingChecks({ headSha: HEAD_A, expectedHeadSha: HEAD_A })
  engine.updateConfig({ ...cfg, checksHeadSha: HEAD_B })
  await engine.requestReviewer('octocat')
  expect(engine.error).toBe('Reviewer unavailable')

  resolveRerun({ ok: false, error: 'Stale rerun refusal' })
  await pendingRerun
  expect(engine.error).toBe('Reviewer unavailable')
})
