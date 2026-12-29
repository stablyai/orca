import { expect, it } from 'vitest'
import { parseTaskQuery } from '../../../../shared/work-items/task-query'
import { buildWorkItemListRequest } from './work-item-list-request'
import { buildWorkItemSearch } from './work-item-search-query'

const REPO = { owner: 'o', repo: 'p' }

function prSearchArg(args: string[]): string {
  const index = args.indexOf('--search')
  expect(index).toBeGreaterThanOrEqual(0)
  return args[index + 1]!
}

it('keeps a top-level OR of qualifier groups inside the repo filter', () => {
  const query = parseTaskQuery('is:issue author:a author:b (label:x) OR (label:"y z")')
  // Why: unwrapped, advanced search returns matches from every repository on GitHub.
  expect(buildWorkItemSearch(REPO, query)).toEqual({
    search: 'repo:o/p is:issue (author:a OR author:b) ((label:x) OR (label:"y z"))',
    advanced: true
  })
})

it('wraps top-level OR in PR list requests without breaking dangling or ungrouped text', () => {
  // Why: PR searches run on GitHub ISSUE_ADVANCED, where unwrapped top-level OR escapes preceding filters and traps sort:created-desc.
  for (const [rawQuery, expectedSearchTerms] of [
    [
      'is:pr is:closed (label:bug) OR (label:enhancement)',
      'is:closed -is:merged ((label:bug) OR (label:enhancement)) sort:created-desc'
    ],
    ['is:pr is:open foo OR bar', 'is:open (foo OR bar) sort:created-desc'],
    ['is:pr is:open NOT a OR b', 'is:open (NOT a OR b) sort:created-desc'],
    ['is:pr is:open "a \\" OR b" OR c', 'is:open ("a \\" OR b" OR c) sort:created-desc'],
    // Dangling operators (including bare OR left behind by lifted qualifiers) return 0 if wrapped.
    ['is:pr is:open author:a OR author:b', 'is:open (author:a OR author:b) OR sort:created-desc'],
    ['is:pr is:open foo OR', 'is:open foo OR sort:created-desc'],
    ['is:pr is:open OR foo', 'is:open OR foo sort:created-desc'],
    ['is:pr is:open foo OR bar AND', 'is:open foo OR bar AND sort:created-desc'],
    ['is:pr is:open foo OR bar NOT', 'is:open foo OR bar NOT sort:created-desc'],
    // Already grouped, quoted, non-OR, and unbalanced/unquoted-backslash text stay unwrapped.
    [
      'is:pr is:open (label:bug OR label:enhancement)',
      'is:open (label:bug OR label:enhancement) sort:created-desc'
    ],
    ['is:pr is:open "foo OR bar"', 'is:open "foo OR bar" sort:created-desc'],
    ['is:pr is:open base:main', 'is:open base:main sort:created-desc'],
    ['is:pr is:open (foo OR bar', 'is:open (foo OR bar sort:created-desc'],
    ['is:pr is:open foo OR bar\\', 'is:open foo OR bar\\ sort:created-desc']
  ] as const) {
    const request = buildWorkItemListRequest({
      kind: 'pr',
      ownerRepo: REPO,
      limit: 24,
      query: parseTaskQuery(rawQuery),
      page: 1
    })
    expect(prSearchArg(request.args)).toBe(expectedSearchTerms)
    expect(request.search).toBe(`( ${expectedSearchTerms} ) repo:o/p type:pr`)
  }
})

it('uses updated-desc sorting when requested for issue and PR list requests', () => {
  const issueRequest = buildWorkItemListRequest({
    kind: 'issue',
    ownerRepo: REPO,
    limit: 24,
    query: parseTaskQuery('is:open'),
    page: 1,
    sort: 'updated'
  })
  expect(issueRequest.args[3]).toContain('&sort=updated&order=desc')

  const prRequest = buildWorkItemListRequest({
    kind: 'pr',
    ownerRepo: REPO,
    limit: 24,
    query: parseTaskQuery('is:open'),
    page: 1,
    sort: 'updated'
  })
  expect(prSearchArg(prRequest.args)).toBe('is:open sort:updated-desc')
})
