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
    // Only a pull request has reviewers.
    [
      'review-requested:a OR reviewed-by:a',
      'is:pull-request (review-requested:a OR reviewed-by:a)',
      true
    ],
    // Still being typed.
    ['is:issue label:x OR', 'is:issue label:x', false],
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
