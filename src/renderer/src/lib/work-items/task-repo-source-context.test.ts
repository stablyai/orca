import { describe, expect, it } from 'vitest'
import { buildGitLabProviderIdentity } from './task-repo-source-context'

describe('buildGitLabProviderIdentity', () => {
  it('keeps the instance subfolder in the web URL but not in the project id', () => {
    expect(
      buildGitLabProviderIdentity({ host: 'example.com', path: 'team/app', subfolder: 'gitlab' })
    ).toMatchObject({
      projectId: 'team/app',
      namespace: 'team',
      webUrl: 'https://example.com/gitlab/team/app'
    })
  })

  it('builds root-installed web URLs from the host and path', () => {
    expect(buildGitLabProviderIdentity({ host: 'gitlab.com', path: 'group/sub/app' }).webUrl).toBe(
      'https://gitlab.com/group/sub/app'
    )
  })
})
