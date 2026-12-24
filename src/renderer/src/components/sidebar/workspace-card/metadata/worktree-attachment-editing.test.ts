import { describe, expect, it } from 'vitest'
import { parseWorkspaceAttachmentInput } from './worktree-attachment-editing'

function readReference(url: string): string | null {
  const item = parseWorkspaceAttachmentInput(url, 'github-pr')
  return item && `${item.provider} ${item.type} ${item.number}`
}

describe('parseWorkspaceAttachmentInput', () => {
  it('reads a review link copied from one of the review tabs', () => {
    expect(
      [
        'https://bitbucket.org/ws/repo/pull-requests/12/diff',
        'https://bitbucket.example.com/projects/PROJ/repos/repo/pull-requests/12/overview',
        'https://codeberg.org/o/r/pulls/12/files',
        'https://gitlab.com/pulls/12/-/merge_requests/3'
      ].map(readReference)
    ).toEqual(['bitbucket pr 12', 'bitbucket pr 12', 'gitea pr 12', 'gitlab mr 3'])
  })

  it('saves a GitHub link pasted without a scheme as an https URL', () => {
    expect(parseWorkspaceAttachmentInput('github.com/acme/app/pull/12', 'github-pr')).toEqual({
      provider: 'github',
      type: 'pr',
      number: 12,
      url: 'https://github.com/acme/app/pull/12'
    })
  })
})
