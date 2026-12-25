import { beforeEach, describe, expect, it, vi } from 'vitest'

const { ghExecFileAsyncMock } = vi.hoisted(() => ({
  ghExecFileAsyncMock: vi.fn<(args: string[]) => Promise<{ stdout: string; stderr: string }>>()
}))

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: ghExecFileAsyncMock
}))
vi.mock('../repositories/github-api-repository', () => ({
  resolveGitHubRepoExecution: vi.fn(async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets' },
    ghOptions: {}
  })),
  resolveIssueGitHubApiRepositorySource: vi.fn()
}))

import { updateIssue } from './issue-update'

const ALREADY_CLOSED = '! Issue acme/widgets#7 (Title) is already closed\n'

function graphqlCalls(): string[][] {
  return ghExecFileAsyncMock.mock.calls
    .map(([args]) => args)
    .filter((args) => args[1] === 'graphql')
}

describe('updateIssue close reason', () => {
  beforeEach(() => {
    ghExecFileAsyncMock.mockReset()
  })

  it('changes the reason of an issue that is already closed', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce({ stdout: '', stderr: ALREADY_CLOSED })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ data: { repository: { issue: { id: 'I_7' } } } }),
        stderr: ''
      })
      .mockResolvedValueOnce({ stdout: '{}', stderr: '' })

    const result = await updateIssue('/repo', 7, { state: 'closed', stateReason: 'not_planned' })

    expect(result).toEqual({ ok: true, bodyImageUrls: undefined })
    const [lookup, mutation] = graphqlCalls()
    expect(lookup).toEqual(
      expect.arrayContaining(['number=7', 'withDuplicate=false', 'owner=acme', 'name=widgets'])
    )
    expect(mutation).toEqual(expect.arrayContaining(['issueId=I_7', 'stateReason=NOT_PLANNED']))
    expect(mutation.some((arg) => arg.startsWith('duplicateIssueId='))).toBe(false)
  })

  it('links the duplicate target when re-closing as a duplicate', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce({ stdout: '', stderr: ALREADY_CLOSED })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          data: { repository: { issue: { id: 'I_7' }, duplicate: { id: 'I_3' } } }
        }),
        stderr: ''
      })
      .mockResolvedValueOnce({ stdout: '{}', stderr: '' })

    await updateIssue('/repo', 7, { state: 'closed', stateReason: 'duplicate', duplicateOf: 3 })

    const [lookup, mutation] = graphqlCalls()
    expect(lookup).toEqual(expect.arrayContaining(['duplicateOf=3', 'withDuplicate=true']))
    expect(mutation).toEqual(
      expect.arrayContaining(['issueId=I_7', 'stateReason=DUPLICATE', 'duplicateIssueId=I_3'])
    )
  })

  it('reports a failure when the reason write fails', async () => {
    ghExecFileAsyncMock
      .mockResolvedValueOnce({ stdout: '', stderr: ALREADY_CLOSED })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ data: { repository: { issue: { id: 'I_7' } } } }),
        stderr: ''
      })
      .mockRejectedValueOnce(new Error('GraphQL: Resource not accessible by integration'))

    const result = await updateIssue('/repo', 7, { state: 'closed', stateReason: 'completed' })

    expect(result.ok).toBe(false)
  })

  it.each(['Title', 'Tab is already closed', 'Tab (main) is already closed'])(
    'does not write again when gh closed the open issue "%s"',
    async (title) => {
      ghExecFileAsyncMock.mockResolvedValueOnce({
        stdout: '',
        stderr: `✓ Closed issue acme/widgets#7 (${title})\n`
      })

      await updateIssue('/repo', 7, { state: 'closed', stateReason: 'not_planned' })

      expect(ghExecFileAsyncMock.mock.calls.map(([args]) => args)).toEqual([
        ['issue', 'close', '7', '--repo', 'acme/widgets', '--reason', 'not planned']
      ])
    }
  )

  it.each(['0', '-1', '1.5', '9007199254740992', '"@/etc/passwd"'])(
    'rejects the duplicate target %s before calling gh',
    async (duplicateOf) => {
      const updates = JSON.parse(
        `{"state":"closed","stateReason":"duplicate","duplicateOf":${duplicateOf}}`
      )

      expect((await updateIssue('/repo', 7, updates)).ok).toBe(false)
      expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
    }
  )

  it('leaves an already closed issue alone when no reason was chosen', async () => {
    ghExecFileAsyncMock.mockResolvedValueOnce({ stdout: '', stderr: ALREADY_CLOSED })

    await updateIssue('/repo', 7, { state: 'closed' })

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
  })
})
