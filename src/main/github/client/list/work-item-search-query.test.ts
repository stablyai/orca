import { expect, it } from 'vitest'
import { parseTaskQuery } from '../../../../shared/work-items/task-query'
import { buildWorkItemSearch } from './work-item-search-query'

const REPO = { owner: 'o', repo: 'p' }

it('keeps a top-level OR of qualifier groups inside the repo filter', () => {
  const query = parseTaskQuery('is:issue author:a author:b (label:x) OR (label:"y z")')
  // Why: unwrapped, advanced search returns matches from every repository on GitHub.
  expect(buildWorkItemSearch(REPO, query)).toEqual({
    search: 'repo:o/p is:issue (author:a OR author:b) ((label:x) OR (label:"y z"))',
    advanced: true
  })
})

it('leaves plain-text groups on legacy search', () => {
  // Why: advanced search loses results that legacy search returns for parenthesized text.
  for (const text of [
    'fix(auth) (node:http OR index.js:1:1 OR "label:b")',
    'a OR b (type:module)'
  ]) {
    const query = parseTaskQuery(`is:issue author:a author:b ${text}`)
    expect(buildWorkItemSearch(REPO, query)).toEqual({
      search: `repo:o/p is:issue author:a author:b ${text}`,
      advanced: false
    })
  }
})
