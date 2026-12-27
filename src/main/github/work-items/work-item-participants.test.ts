import { afterEach, describe, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { getMentionParticipants, getWorkItemParticipants } from './work-item-participants'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ghExecFileAsync: vi.fn()
}))

afterEach(() => {
  vi.mocked(ghExecFileAsync).mockReset()
})

const repository = { owner: 'acme', repo: 'widgets', host: 'github.com' }
const commentBase = {
  authorAvatarUrl: '',
  body: 'Review note',
  createdAt: '2026-01-01T00:00:00Z',
  url: 'https://github.com/acme/widgets/pull/12#issuecomment-1'
}

describe('getMentionParticipants', () => {
  it('recovers resolved human users from partial GraphQL output when a bot login returns NOT_FOUND', async () => {
    const stdout = JSON.stringify({
      data: {
        u0: null,
        u1: {
          login: 'alice',
          name: 'Alice',
          avatarUrl: 'https://avatars.githubusercontent.com/u/1?s=48'
        }
      },
      errors: [
        {
          type: 'NOT_FOUND',
          path: ['u0'],
          locations: [{ line: 1, column: 9 }],
          message: "Could not resolve to a User with the login of 'coderabbitai'."
        }
      ]
    })
    vi.mocked(ghExecFileAsync).mockRejectedValueOnce(
      Object.assign(
        new Error("gh: Could not resolve to a User with the login of 'coderabbitai'."),
        {
          stdout,
          stderr: "gh: Could not resolve to a User with the login of 'coderabbitai'."
        }
      )
    )

    const result = await getMentionParticipants(
      '/repo',
      { number: 12, type: 'pr', author: 'coderabbitai' },
      [{ ...commentBase, id: 1, author: 'alice' }],
      [],
      repository
    )

    expect(result).toEqual([
      {
        login: 'alice',
        name: 'Alice',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1?s=48'
      }
    ])
  })

  it('keeps participants from partial GraphQL output when gh reports field errors', async () => {
    const stdout = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            participants: {
              nodes: [
                {
                  login: 'alice',
                  name: 'Alice',
                  avatarUrl: 'https://avatars.githubusercontent.com/u/1?s=48'
                }
              ]
            }
          }
        }
      },
      errors: [{ path: ['repository', 'pullRequest', 'participants'] }]
    })
    vi.mocked(ghExecFileAsync).mockRejectedValueOnce(
      Object.assign(new Error('gh: GraphQL request failed'), { stdout })
    )

    const result = await getWorkItemParticipants('/repo', { number: 12, type: 'pr' }, repository)

    expect(result).toEqual([
      {
        login: 'alice',
        name: 'Alice',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1?s=48'
      }
    ])
  })
})
