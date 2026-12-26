import { describe, expect, test } from 'vitest'
import { checksPanelCreatedReviewRefreshArgs } from './use-checks-panel-created-review'

describe('checksPanelCreatedReviewRefreshArgs', () => {
  test('keeps a created review on the repository execution host', () => {
    expect(
      checksPanelCreatedReviewRefreshArgs(
        {
          id: 'repo-1',
          path: '/workspace/repo',
          connectionId: null,
          executionHostId: 'runtime:host-a'
        },
        'feature/review',
        'head-1',
        {
          linkedGitHubPR: null,
          fallbackGitHubPR: null,
          linkedGitLabMR: 42,
          linkedBitbucketPR: null,
          linkedAzureDevOpsPR: null,
          linkedGiteaPR: null
        }
      )
    ).toMatchObject({
      repoId: 'repo-1',
      repoOwnerExecutionHostId: 'runtime:host-a',
      branch: 'feature/review',
      currentHeadOid: 'head-1',
      linkedGitLabMR: 42
    })
  })
})
