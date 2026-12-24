import { describe, expect, it } from 'vitest'
import {
  githubQueryFromSearchField,
  githubSearchFieldText,
  withoutTabQualifiers
} from './github-task-search-field'

const PRESET = 'assignee:@me is:issue is:open'

describe('GitHub search field', () => {
  it('keeps the preset under plain words and gives back exactly what was typed', () => {
    for (const typed of ['', 'r', 'rounding ', 'rounding error']) {
      const query = githubQueryFromSearchField(typed, PRESET)
      expect(query === PRESET || query.startsWith(`${PRESET} `)).toBe(true)
      expect(githubSearchFieldText(query, PRESET)).toBe(typed.trim() === '' ? '' : typed)
    }
  })

  it('lets a qualifier replace the preset', () => {
    const query = githubQueryFromSearchField('is:closed label:bug', PRESET)
    expect(query).toBe('is:closed label:bug')
    expect(githubSearchFieldText(query, PRESET)).toBe('is:closed label:bug')
  })

  it('keeps the preset when a colon belongs to the searched text', () => {
    for (const typed of ['TypeError: x is undefined', '"fatal error: connection reset"']) {
      expect(githubQueryFromSearchField(typed, PRESET)).toBe(`${PRESET} ${typed}`)
    }
  })
})

it("drops the tab's own words from a search and keeps every other filter", () => {
  expect(
    withoutTabQualifiers('is:pull-request type:"Bug" is:open type:issue label:bug "is:open" crash')
  ).toBe('type:"Bug" label:bug "is:open" crash')
  expect(withoutTabQualifiers('is:open (is:draft OR is:open OR is:merged)')).toBe(
    '(is:draft OR is:open OR is:merged)'
  )
})
