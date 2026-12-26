import { describe, expect, it } from 'vitest'
import { resolveWorkspaceIssueReferenceProps } from './workspace-issue-reference-target'

const githubItem = {
  provider: 'github' as const,
  type: 'issue' as const,
  number: 12,
  title: 'Old',
  url: 'https://github.com/acme/old/issues/12'
}

describe('resolveWorkspaceIssueReferenceProps', () => {
  it('uses the creation item when it matches the linked issue', () => {
    expect(
      resolveWorkspaceIssueReferenceProps(
        { linkedIssue: 12, linkedGitLabIssue: null, linkedWorkItem: githubItem },
        null
      )
    ).toEqual({ githubRepo: { owner: 'acme', repo: 'old', host: 'github.com' } })
  })

  it('ignores a GitHub creation item once the workspace links a GitLab issue', () => {
    const workspace = { linkedIssue: null, linkedGitLabIssue: 7, linkedWorkItem: githubItem }
    expect(resolveWorkspaceIssueReferenceProps(workspace, null)).toEqual({})
    expect(
      resolveWorkspaceIssueReferenceProps(workspace, {
        provider: 'gitlab',
        url: 'https://git.acme.dev/team/app/-/merge_requests/3'
      })
    ).toEqual({ gitlabProject: { host: 'git.acme.dev', path: 'team/app' } })
  })
  it('ignores a same-forge item from another project after a number-only relink', () => {
    const staleItem = {
      provider: 'gitlab' as const,
      type: 'issue' as const,
      number: 3,
      title: 'Old',
      url: 'https://git.acme.dev/team/old/-/issues/3'
    }
    const workspace = { linkedIssue: null, linkedGitLabIssue: 7, linkedWorkItem: staleItem }
    expect(resolveWorkspaceIssueReferenceProps(workspace, null)).toEqual({})
    const current = { ...staleItem, number: 7, url: 'https://git.acme.dev/team/app/-/issues/7' }
    expect(
      resolveWorkspaceIssueReferenceProps({ ...workspace, linkedItems: [current] }, null)
    ).toEqual({ gitlabProject: { host: 'git.acme.dev', path: 'team/app' } })
  })

  it.each([
    ['%73quad', { githubRepo: { owner: 'squad', repo: 'app', host: 'github.com' } }],
    ['%E0%A4%A', {}],
    ['a%2Fb', {}]
  ])('decodes a stored GitHub owner once, or leaves the note plain: %s', (owner, expected) => {
    const linkedWorkItem = { ...githubItem, url: `https://github.com/${owner}/app/issues/12` }
    expect(
      resolveWorkspaceIssueReferenceProps(
        { linkedIssue: 12, linkedGitLabIssue: null, linkedWorkItem },
        null
      )
    ).toEqual(expected)
  })
})
