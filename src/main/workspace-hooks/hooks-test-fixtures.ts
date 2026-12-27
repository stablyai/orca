import type { Repo } from '../../shared/repository/repo-types'

export const makeHookTestRepo = (hookSettings?: unknown): Repo =>
  ({
    id: 'test-id',
    path: '/test/repo',
    displayName: 'Test Repo',
    badgeColor: '#000',
    addedAt: Date.now(),
    hookSettings
  }) as unknown as Repo
