import { describe, expect, it, vi } from 'vitest'
import { resolveWorkerWorktreeCreationTarget } from './worker-worktree-creation'

function resolve(
  params: { name?: string; allowDuplicate?: boolean },
  showRepo: () => Promise<{ id: string }>
) {
  return resolveWorkerWorktreeCreationTarget({
    runtime: { showManagedWorktree: vi.fn(), showRepo: vi.fn(showRepo) },
    requestedWorktree: 'new-top-level',
    callerWorktreeId: 'repo_a::/work/coordinator',
    params: { repo: 'name:billing', ...params }
  })
}

// What the runtime's showRepo throws when no repo matches.
const notFound = () => Promise.reject(new Error('repo_not_found'))

describe('resolveWorkerWorktreeCreationTarget', () => {
  it('pins creation to the id the repo selector resolved to', async () => {
    await expect(
      resolve({ name: 'audit' }, () => Promise.resolve({ id: 'repo_a' }))
    ).resolves.toEqual({
      repoSelector: 'id:repo_a',
      repoId: 'repo_a'
    })
  })

  it('refuses a named start before any Dispatch when its repo does not resolve', async () => {
    await expect(resolve({ name: 'audit' }, notFound)).rejects.toMatchObject({
      code: 'selector_not_found',
      data: { effectsApplied: false, flag: '--repo', value: 'name:billing' }
    })
    const ambiguous = new Error('selector_ambiguous')
    await expect(resolve({ name: 'audit' }, () => Promise.reject(ambiguous))).rejects.toBe(
      ambiguous
    )
  })

  it('leaves an unnamed or duplicate start to fail at creation as before', async () => {
    await expect(resolve({}, notFound)).resolves.toEqual({ repoSelector: 'name:billing' })
    await expect(resolve({ name: 'audit', allowDuplicate: true }, notFound)).resolves.toEqual({
      repoSelector: 'name:billing'
    })
  })
})
