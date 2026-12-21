import { describe, expect, it, vi } from 'vitest'
import { resolveCliSetupCreateFields } from './worktree-setup-approval'

describe('resolveCliSetupCreateFields', () => {
  it('uses setupTrust.contentHash from repo.hooks and forwards repoHostId on explicit --setup run', async () => {
    const call = vi.fn().mockResolvedValue({
      result: { setupTrust: { contentHash: 'abc123' } }
    })
    const flags = new Map<string, string | boolean>([['setup', 'run']])
    const fields = await resolveCliSetupCreateFields(
      { call },
      { repo: 'id:repo-1', repoHostId: 'wsl:Ubuntu' },
      flags,
      'release'
    )
    expect(call).toHaveBeenCalledWith('repo.hooks', {
      repo: 'id:repo-1',
      repoHostId: 'wsl:Ubuntu',
      createSource: { kind: 'base', baseBranch: 'release' }
    })
    expect(fields).toEqual({
      runHooks: false,
      setupDecision: 'run',
      approvedSetupHash: 'abc123'
    })
  })

  it('skips repo.hooks when neither --setup run nor --run-hooks is passed', async () => {
    const call = vi.fn()
    const fields = await resolveCliSetupCreateFields(
      { call },
      { repo: 'id:repo-1' },
      new Map(),
      undefined
    )
    expect(call).not.toHaveBeenCalled()
    expect(fields).toEqual({ runHooks: false })
  })
})
