import type { Repo } from '../../shared/repository/repo-types'

import { join } from 'node:path'

export const TEST_REPO_PATH = join('/test/repo')
export const TEST_WORKTREE_PATH = join('/test/worktree')

export const makeHookTestRepo = (hookSettings?: unknown): Repo =>
  ({
    id: 'test-id',
    path: '/test/repo',
    displayName: 'Test Repo',
    badgeColor: '#000',
    addedAt: Date.now(),
    hookSettings
  }) as unknown as Repo
