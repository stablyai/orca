import { describe, expect, it } from 'vitest'
import { parseTaskQuery } from '../../../../../../shared/work-items/task-query'
import { shouldSoftHideTaskPageGitHubWorkItem } from './task-page-github-work-item-filter-membership'

describe.each(['review-requested:@me is:pr is:open', 'review-requested:someone is:pr is:open'])(
  'shouldSoftHideTaskPageGitHubWorkItem %s',
  (rawQuery) => {
    it('keeps a PR whose only review request is a team the server matched', () => {
      expect(
        shouldSoftHideTaskPageGitHubWorkItem({
          item: { state: 'open', reviewRequests: [], hasTeamReviewRequests: true },
          query: parseTaskQuery(rawQuery),
          viewerLogin: 'me',
          skipMeQualifiers: false
        })
      ).toBe(false)
    })
  }
)
