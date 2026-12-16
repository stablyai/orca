import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { hasSameGitRemoteIdentity } from './repo-git-remote-identity-enrichment'

function repo(remoteUrl: string): Repo {
  return {
    id: 'repo',
    kind: 'git',
    path: '/workspace/repo',
    gitRemoteIdentity: {
      canonicalKey: 'ghe.example/owner/repo',
      remoteName: 'origin',
      remoteUrl
    }
  } as Repo
}

describe('hasSameGitRemoteIdentity', () => {
  it('rejects a probe snapshot when the remote URL changed but the canonical key did not', () => {
    expect(
      hasSameGitRemoteIdentity(
        repo('ssh://git@ghe.example:2222/owner/repo.git'),
        repo('ssh://git@ghe.example:3333/owner/repo.git')
      )
    ).toBe(false)
  })
})
