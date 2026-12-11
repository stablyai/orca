import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('./worktree-stat-queries')
  vi.resetModules()
})

it('retries the in-process queries import after a failed load instead of caching the rejection', async () => {
  vi.resetModules()
  vi.doMock('./worktree-stat-queries', () => {
    throw new Error('simulated chunk load failure')
  })
  const { readWorktreeStats } = await import('./worktree-stat-client')
  const query = {
    type: 'directory',
    path: join(tmpdir(), 'orca-missing-worktree-stat-dir')
  } as const
  await expect(readWorktreeStats(query)).rejects.toThrow()

  vi.doUnmock('./worktree-stat-queries')
  await expect(readWorktreeStats(query)).resolves.toEqual({ type: 'directory', exists: false })
})
