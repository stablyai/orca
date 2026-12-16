import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { repo } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { assertWorktreeRemovalProjectStillOrphaned } from './worktree-removal-repo-owner'

describe('assertWorktreeRemovalProjectStillOrphaned', () => {
  it('allows cleanup while the project is absent and refuses if any host re-registers it', () => {
    let repos: Repo[] = []
    const store = {
      getRepos: () => repos,
      getRepo: () => undefined
    }

    expect(() => assertWorktreeRemovalProjectStillOrphaned(store, 'repo-1')).not.toThrow()
    repos = [repo('repo-1', '/checkout')]
    expect(() => assertWorktreeRemovalProjectStillOrphaned(store, 'repo-1')).toThrow(
      'Project repo-1 is tracked again; refresh projects before removing this workspace.'
    )
  })
})
