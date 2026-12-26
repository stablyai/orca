import { describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { assertGitLabLinkFlagProjectsMatch } from './worktree-gitlab-link-context'

function clientReturningRepoRemote(remoteUrl: string): RuntimeClient {
  const client = new RuntimeClient(process.cwd())
  vi.spyOn(client, 'call').mockImplementation(async (method) => {
    if (method === 'repo.show') {
      return {
        id: 'req-1',
        ok: true as const,
        result: { repo: { gitRemoteIdentity: { remoteUrl } } } as never
      }
    }
    throw new Error(`Unexpected RPC method: ${method}`)
  })
  return client
}

describe('assertGitLabLinkFlagProjectsMatch', () => {
  it('accepts GitLab URLs when project path casing differs from the stored remote', async () => {
    const client = clientReturningRepoRemote('git@gitlab.com:acme/sub-group/app.git')

    await expect(
      assertGitLabLinkFlagProjectsMatch(
        new Map<string, string | boolean>([
          ['gitlab-issue', 'https://gitlab.com/Acme/Sub-Group/App/-/issues/42'],
          ['gitlab-mr', 'https://gitlab.com/ACME/SUB-GROUP/APP/-/merge_requests/7']
        ]),
        client,
        { repo: 'id:repo-1' }
      )
    ).resolves.toBeUndefined()
  })

  it('accepts www.gitlab.com URLs against a gitlab.com stored remote', async () => {
    const client = clientReturningRepoRemote('https://gitlab.com/acme/app.git')

    await expect(
      assertGitLabLinkFlagProjectsMatch(
        new Map<string, string | boolean>([
          ['gitlab-issue', 'https://www.gitlab.com/Acme/App/-/issues/12']
        ]),
        client,
        { repo: 'id:repo-1' }
      )
    ).resolves.toBeUndefined()
  })

  it('still rejects URLs pointing to a different project or host', async () => {
    const client = clientReturningRepoRemote('https://gitlab.com/acme/app.git')

    await expect(
      assertGitLabLinkFlagProjectsMatch(
        new Map<string, string | boolean>([
          ['gitlab-issue', 'https://gitlab.com/acme/other/-/issues/42']
        ]),
        client,
        { repo: 'id:repo-1' }
      )
    ).rejects.toBeInstanceOf(RuntimeClientError)

    await expect(
      assertGitLabLinkFlagProjectsMatch(
        new Map<string, string | boolean>([
          ['gitlab-mr', 'https://gitlab.example.com/acme/app/-/merge_requests/7']
        ]),
        client,
        { repo: 'id:repo-1' }
      )
    ).rejects.toBeInstanceOf(RuntimeClientError)
  })
})
