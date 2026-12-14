import { existsSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  createGiteaCleanupFixture,
  disposeGiteaCleanupFixtures,
  git
} from './workspace-cleanup-gitea.test-fixture'

afterEach(disposeGiteaCleanupFixtures)

it.each([
  {
    boundary: 'installation-path case',
    providerBase: 'https://forge.example/forge',
    linkedBase: 'https://forge.example/Forge'
  },
  {
    boundary: 'URL scheme',
    providerBase: 'https://forge.example/gitea',
    linkedBase: 'http://forge.example/gitea'
  }
])(
  'keeps a checkout after its linked review crosses $boundary',
  async ({ providerBase, linkedBase }) => {
    vi.stubEnv('ORCA_GITEA_API_BASE_URL', providerBase)
    const s = await createGiteaCleanupFixture(false, 0, providerBase)
    const merged = await s.collect()
    expect(merged.input.git.merge?.mergedReview?.containsHead).toBe(true)
    expect(evaluateWorkspaceCleanup(merged.input, merged.policy, s.now).action).toBe('delete')

    s.store.setWorktreeMeta(s.target, {
      linkedItems: [
        {
          provider: 'gitea',
          type: 'pr',
          number: 99,
          url: `${linkedBase}/cleanup/example/pulls/99`
        }
      ]
    })
    const relinked = await s.collect()
    expect(relinked.input.blockers).toContain('open-pr')
    expect(relinked.input.git.merge?.mergedReview).toBeUndefined()
    expect(evaluateWorkspaceCleanup(relinked.input, relinked.policy, s.now).action).toBe('keep')
    expect(await s.remove(merged)).toMatchObject({ outcome: 'kept' })
    expect(existsSync(s.worktreePath)).toBe(true)
    expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
  }
)
