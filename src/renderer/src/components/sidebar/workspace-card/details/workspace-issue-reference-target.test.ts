import { describe, expect, it } from 'vitest'
import { linkGitHubReferences } from '#shared/github/markdown/github-reference-links'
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

  it('keeps a Codeberg issue saved under the GitHub provider on its own repository', () => {
    const linkedWorkItem = { ...githubItem, url: 'https://codeberg.org/acme/old/issues/12' }
    expect(
      resolveWorkspaceIssueReferenceProps(
        { linkedIssue: 12, linkedGitLabIssue: null, linkedWorkItem },
        null
      )
    ).toEqual({ githubRepo: { owner: 'acme', repo: 'old', host: 'codeberg.org' } })
  })

  it('ignores a GitHub creation item once the workspace links a GitLab issue', () => {
    const workspace = { linkedIssue: null, linkedGitLabIssue: 7, linkedWorkItem: githubItem }
    expect(resolveWorkspaceIssueReferenceProps(workspace, null)).toEqual({})
    // The review can live in another project than issue 7.
    const review = { provider: 'gitlab', url: 'https://git.acme.dev/team/app/-/merge_requests/3' }
    expect(resolveWorkspaceIssueReferenceProps(workspace, review)).toEqual({})
  })

  it('uses the review, not a creation issue whose link was cleared', () => {
    const workspace = { linkedIssue: null, linkedGitLabIssue: null, linkedWorkItem: githubItem }
    const review = { provider: 'gitlab', url: 'https://git.acme.dev/team/app/-/merge_requests/3' }
    expect(resolveWorkspaceIssueReferenceProps(workspace, review)).toEqual({
      gitlabProject: { host: 'git.acme.dev', path: 'team/app' }
    })
  })

  it('uses a matching https link saved behind an http one', () => {
    const httpItem = { ...githubItem, url: 'http://ghe.acme.dev/acme/old/issues/12' }
    const httpsItem = { ...githubItem, url: 'https://ghe.acme.dev/acme/old/issues/12' }
    expect(
      resolveWorkspaceIssueReferenceProps(
        {
          linkedIssue: 12,
          linkedGitLabIssue: null,
          linkedWorkItem: httpItem,
          linkedItems: [httpItem, httpsItem]
        },
        null
      )
    ).toEqual({ githubRepo: { owner: 'acme', repo: 'old', host: 'ghe.acme.dev' } })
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

  it('links a bare GitLab number to the stored project and leaves other references as text', () => {
    const linkedWorkItem = {
      provider: 'gitlab' as const,
      type: 'issue' as const,
      number: 7,
      title: 'Current',
      url: 'https://git.acme.dev/team/%73ub/app/-/issues/7'
    }
    const { gitlabProject } = resolveWorkspaceIssueReferenceProps(
      { linkedIssue: null, linkedGitLabIssue: 7, linkedWorkItem },
      null
    )
    const httpItem = { ...linkedWorkItem, url: 'http://git.acme.dev/team/app/-/issues/7' }
    expect(
      resolveWorkspaceIssueReferenceProps(
        { linkedIssue: null, linkedGitLabIssue: 7, linkedWorkItem: httpItem },
        null
      )
    ).toEqual({})
    const text = { type: 'text', value: 'see #7, other/lib#8 and #12345678901234567890' }
    const paragraph = { type: 'paragraph', children: [text] }
    linkGitHubReferences(paragraph, gitlabProject ?? null)
    expect(paragraph.children.flatMap((node) => ('url' in node ? [node.url] : []))).toEqual([
      'https://git.acme.dev/team/sub/app/-/issues/7'
    ])
  })
})
