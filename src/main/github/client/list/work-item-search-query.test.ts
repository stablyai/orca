import { expect, it } from 'vitest'
import { isViewerPullRequestQuery } from '../../../../shared/github/work-items/viewer-pull-requests'
import { parseTaskQuery } from '../../../../shared/work-items/task-query'
import { buildSearchQueryString } from './work-item-search-query'

it('keeps a typed OR inside the @me anchor of an All of GitHub search', () => {
  const typedOr = parseTaskQuery('review-requested:@me author:alice author:bob fix OR bug')
  expect(isViewerPullRequestQuery(typedOr)).toBe(true)
  expect(buildSearchQueryString(null, { ...typedOr, scope: 'pr' }, { advanced: true })).toBe(
    'is:pull-request (author:alice OR author:bob) review-requested:@me (fix OR bug)'
  )
  expect(isViewerPullRequestQuery(parseTaskQuery('author:@me fix) OR (bug'))).toBe(false)
})
