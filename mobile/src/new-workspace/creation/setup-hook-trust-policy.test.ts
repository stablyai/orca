import { describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { automationRepoSchema } from '../../automations/automation-target-inventory'
import { createdSetupReviewPrompt } from './created-worktree-setup-review'
import { persistSetupHookTrustApproval } from './setup-hook-trust'

describe('mobile per-version setup hook trust', () => {
  it('preserves hookSettings.setupTrustPolicy on automationRepoSchema', () => {
    const parsed = automationRepoSchema.parse({
      id: 'r1',
      displayName: 'Repo 1',
      path: '/repo-1',
      executionHostId: 'local',
      hookSettings: { setupTrustPolicy: 'per-version', extra: true }
    })
    expect(parsed.hookSettings?.setupTrustPolicy).toBe('per-version')
  })

  it('marks createdSetupReviewPrompt as versionOnly for single-host per-version repos', () => {
    const prompt = createdSetupReviewPrompt({
      repo: { id: 'r1', displayName: 'Repo 1' },
      repos: [{ id: 'r1', hookSettings: { setupTrustPolicy: 'per-version' } }],
      trust: {},
      mismatch: { contentHash: 'hash-v2', scriptContent: 'pnpm install' }
    })
    expect(prompt.versionOnly).toBe(true)
  })

  it('keeps Run once non-persisting and never saves Always trust on per-version repos', async () => {
    const client = createFakeRpcClient()
    const sendRequest = vi.spyOn(client, 'sendRequest')
    const repos = [{ id: 'r1', hookSettings: { setupTrustPolicy: 'per-version' as const } }]

    const runOnce = await persistSetupHookTrustApproval({
      client,
      trust: {},
      repos,
      repoId: 'r1',
      contentHash: 'hash-v1',
      alwaysTrust: false,
      saveVersion: false
    })
    expect(runOnce).toEqual({})
    expect(sendRequest).not.toHaveBeenCalled()

    const blockedAlwaysTrust = await persistSetupHookTrustApproval({
      client,
      trust: {},
      repos,
      repoId: 'r1',
      contentHash: 'hash-v1',
      alwaysTrust: true,
      saveVersion: false
    })
    expect(blockedAlwaysTrust).toEqual({})
    expect(sendRequest).not.toHaveBeenCalled()
  })
})
