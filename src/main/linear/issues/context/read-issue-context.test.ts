import { beforeEach, describe, expect, it, vi } from 'vitest'

const resolveIssue = vi.hoisted(() => vi.fn())
vi.mock('./issue-context-resolution', () => ({ resolveIssue }))
vi.mock('./issue-context-sections', () => ({
  readOptionalIncludes: async () => undefined
}))

import { readLinearIssueContext } from './read-issue-context'

const ISSUE_UUID = '3f2a1c9e-8b7d-4e6f-9a0b-1c2d3e4f5a6b'
const noCurrent = async () => {
  throw new Error('current issue should not be resolved')
}

function request(input: string) {
  return {
    input,
    include: {
      comments: false,
      children: false,
      attachments: false,
      relations: false,
      activity: false
    },
    depth: 0
  }
}

describe('readLinearIssueContext issue input', () => {
  beforeEach(() => {
    resolveIssue.mockReset()
    resolveIssue.mockResolvedValue({
      issue: { id: ISSUE_UUID, identifier: 'ENG-123', description: null },
      workspace: { id: 'ws-1', organizationName: 'Acme' }
    })
  })

  it('reads an issue by the UUID that list and search results return', async () => {
    const result = await readLinearIssueContext(request(` ${ISSUE_UUID.toUpperCase()} `), noCurrent)

    expect(resolveIssue).toHaveBeenCalledWith(
      ISSUE_UUID,
      { workspaceId: undefined, organizationUrlKey: undefined },
      undefined
    )
    expect(result.meta.resolved.identifier).toBe('ENG-123')
  })

  it('still reads an issue by identifier and by URL', async () => {
    await readLinearIssueContext(request('eng-123'), noCurrent)
    await readLinearIssueContext(request('https://linear.app/acme/issue/ENG-123/title'), noCurrent)

    expect(
      resolveIssue.mock.calls.map(([identifier, selectors]) => [identifier, selectors])
    ).toEqual([
      ['ENG-123', { workspaceId: undefined, organizationUrlKey: undefined }],
      ['ENG-123', { workspaceId: undefined, organizationUrlKey: 'acme' }]
    ])
  })

  it.each(['3f2a1c9e-8b7d-4e6f-9a0b-1c2d3e4f5a6', '3f2a1c9e8b7d4e6f9a0b1c2d3e4f5a6b', 'not-an-id'])(
    'rejects %s without querying Linear',
    async (input) => {
      await expect(readLinearIssueContext(request(input), noCurrent)).rejects.toMatchObject({
        code: 'linear_issue_required'
      })
      expect(resolveIssue).not.toHaveBeenCalled()
    }
  )
})
