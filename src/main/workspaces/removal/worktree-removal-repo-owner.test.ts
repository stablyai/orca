import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { repo } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { assertWorktreeRemovalProjectStillOrphaned } from './worktree-removal-repo-owner'

describe('assertWorktreeRemovalProjectStillOrphaned', () => {
  it('keeps the selected host when another host owns the same repo ID', () => {
    let repos: Repo[] = []
    const store = {
      getRepos: () => repos,
      getRepo: () => undefined
    }

    repos = [{ ...repo('repo-1', '/ssh-checkout'), executionHostId: 'ssh:other' }]
    expect(() => assertWorktreeRemovalProjectStillOrphaned(store, 'repo-1', 'local')).not.toThrow()

    repos = [repo('repo-1', '/local-checkout')]
    expect(() => assertWorktreeRemovalProjectStillOrphaned(store, 'repo-1', 'local')).toThrow(
      'Project repo-1 is tracked again; refresh projects before removing this workspace.'
    )
  })
})
