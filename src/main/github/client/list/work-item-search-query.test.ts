import { expect, it } from 'vitest'
import { parseTaskQuery, stripRepoQualifiers } from '../../../../shared/work-items/task-query'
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

it('sends filters joined by OR or AND as a search GitHub can answer', () => {
  // Why: lifted out as filters, they leave GitHub a bare operator and the search finds nothing.
  for (const [rawQuery, search, advanced] of [
    ["is:issue label:x OR label:'y z'", 'is:issue (label:x OR label:"y z")', true],
    // Only the filter beside the operator joins it; what follows stays as GitHub would read it.
    ['is:issue author:a label:x OR label:y c', 'is:issue author:a (label:x OR label:y c)', true],
    ['is:issue is:open AND (label:x OR label:y)', 'is:issue is:open ((label:x OR label:y))', true],
    ['is:issue is:open label:x OR is:open label:y', 'is:issue is:open (label:x OR label:y)', true],
    ['is:issue label:x AND label:y OR label:z', 'is:issue (label:x AND label:y OR label:z)', true],
    // A space means AND, so these stay filters.
    ['is:draft AND label:x', 'is:pull-request is:open draft:true label:x', false],
    // Only pull requests have drafts and reviewers.
    ['is:"draft" OR label:x', 'is:pull-request (is:"draft" OR label:x)', true],
    [
      'is:issue reviewed-by:a OR reviewed-by:b',
      'is:pull-request (reviewed-by:a OR reviewed-by:b)',
      true
    ],
    [
      'is:issue (reviewed-by:a) OR reviewed-by:b',
      'is:pull-request ((reviewed-by:a) OR reviewed-by:b)',
      true
    ],
    [
      'is:issue reviewed-by:a OR reviewed-by:b OR',
      'is:pull-request (reviewed-by:a OR reviewed-by:b)',
      true
    ],
    ['is:issue NOT (reviewed-by:a)', 'is:issue (NOT (reviewed-by:a))', true],
    ['is:issue reviewed-by:a OR label:x', 'is:issue (reviewed-by:a OR label:x)', true],
    ['is:issue (is:draft c OR label:x)', 'is:issue ((is:draft c OR label:x))', true],
    // A type covers the whole search, also from inside parentheses. Others stay as typed.
    [
      'crash AND (is:open is:pr label:x label:"y z")',
      'is:pull-request is:open label:x label:"y z" crash',
      false
    ],
    ['crash OR hang (label:x is:pr)', 'is:pull-request label:x crash OR hang', false],
    ['is:issue crash OR hang (label:x c)', 'is:issue (crash OR hang (label:x c))', true],
    ['is:pr (is:draft label:"y z")', 'is:pull-request ((is:draft label:"y z"))', true],
    // GitHub finds nothing for NOT before a filter.
    ['is:issue NOT label:x AND crash', 'is:issue -label:x crash', false],
    ['is:issue assignee:a AND assignee:b', 'is:issue (assignee:a AND assignee:b)', true],
    // Still being typed.
    ['is:issue label:x OR', 'is:issue label:x', false],
    ['is:issue label:x OR label:"y z', 'is:issue (label:x OR label:"y z")', true],
    // The operator joins the words, so the filter still applies to the whole search.
    ['is:issue crash label:x OR hang', 'is:issue label:x crash OR hang', false]
  ] as const) {
    for (const query of [rawQuery, stripRepoQualifiers(rawQuery)]) {
      expect(buildWorkItemSearch(REPO, parseTaskQuery(query))).toEqual({
        search: `repo:o/p ${search}`,
        advanced
      })
    }
  }
})

it('keeps authors joined by OR in the Author filter', () => {
  // Why: as search text, the Filters menu can neither add to them nor clear them.
  const query = parseTaskQuery('is:pr is:open author:a OR author:b OR author:c label:x')
  expect(query).toMatchObject({ authors: ['a', 'b', 'c'], labels: ['x'], freeText: '' })
  const request = buildWorkItemListRequest({
    kind: 'pr',
    ownerRepo: REPO,
    limit: 24,
    query,
    page: 1
  })
  expect(prSearchArg(request.args)).toBe(
    'is:open (author:a OR author:b OR author:c) label:x sort:created-desc'
  )
  expect(parseTaskQuery('is:pr author:a OR author:b OR label:x')).toMatchObject({
    authors: [],
    freeText: 'author:a OR author:b OR label:x'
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
    ['is:pr is:open author:a OR label:b', 'is:open (author:a OR label:b) sort:created-desc'],
    // Dangling operators return 0 if wrapped.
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
