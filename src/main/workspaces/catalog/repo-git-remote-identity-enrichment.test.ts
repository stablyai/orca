import { describe, expect, it } from 'vitest'
import { hasSameGitRemoteIdentity } from './repo-git-remote-identity-enrichment'

function repo(remoteUrl: string) {
  return {
    gitRemoteIdentity: {
      canonicalKey: 'ghe.example/owner/repo',
      remoteName: 'origin',
      remoteUrl
    }
  }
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
