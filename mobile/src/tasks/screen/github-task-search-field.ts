import {
  tokenizeSearchQueryWithRaw,
  tokenizeTaskSearchQuery
} from '../../../../src/shared/work-items/search-query-tokens'

// Only `key:value` is a qualifier: `TypeError: x` and quoted phrases are plain words.
const QUALIFIER = /^-?[a-z][a-z-]*:./i

const TAB_QUALIFIER =
  /^(?:is:(?:issue|pr|pull-request|open|closed|merged)|type:(?:issue|pr|pull-request)|state:.+)$/i

/** A typed search without the kind and state words, which the tab and its filter now say. */
export const withoutTabQualifiers = (text: string): string =>
  tokenizeTaskSearchQuery(text)
    .filter(({ raw }) => !TAB_QUALIFIER.test(raw))
    .map(({ raw }) => raw)
    .join(' ')

export const hasSearchQualifier = (text: string): boolean =>
  tokenizeSearchQueryWithRaw(text).some(({ raw }) => QUALIFIER.test(raw))

/** What the search field shows: the words typed on top of the preset, never the preset itself. */
export function githubSearchFieldText(query: string, presetQuery: string): string {
  if (query.trim() === presetQuery.trim()) {
    return ''
  }
  return query.startsWith(`${presetQuery} `) ? query.slice(presetQuery.length + 1) : query
}

/** The query a field edit stands for: plain words narrow the preset, qualifiers replace it. */
export function githubQueryFromSearchField(text: string, presetQuery: string): string {
  if (text.trim() === '') {
    return presetQuery
  }
  return hasSearchQualifier(text) ? text : `${presetQuery} ${text}`
}
