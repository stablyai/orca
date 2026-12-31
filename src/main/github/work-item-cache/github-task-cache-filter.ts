import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import type { GitHubTaskCacheState } from '#shared/github/work-items/github-task-cache-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { tokenizeTaskSearchQuery } from '#shared/work-items/search-query-tokens'
import type { ParsedTaskQuery } from '#shared/work-items/task-query'
import { sortWorkItemsByNumber } from '#shared/work-items/work-item-order'

type MainWorkItem = Omit<GitHubWorkItem, 'repoId'>

const BOOLEAN_OPERATORS = new Set(['AND', 'OR', 'NOT'])
const UNQUOTED_QUALIFIER = /^-?[a-z][a-z0-9._-]*:\S/i

export function issueCacheStateForQuery(query: ParsedTaskQuery): GitHubTaskCacheState {
  if (query.state === 'open') {
    return 'open'
  }
  if (query.state === 'closed') {
    return 'closed'
  }
  return 'all'
}

export function isUnfilteredIssueListQuery(query: ParsedTaskQuery): boolean {
  return (
    query.scope !== 'pr' &&
    query.state !== 'merged' &&
    !query.draft &&
    query.assignee === null &&
    query.authors.length === 0 &&
    query.reviewRequested === null &&
    query.reviewedBy === null &&
    query.labels.length === 0 &&
    query.freeText.trim() === ''
  )
}

/**
 * Returns true only when local summary filtering preserves GitHub search semantics.
 * Viewer-relative filters (@me), boolean operators, unknown qualifiers, and links stay on live search.
 */
export function canServeIssueQueryFromCache(query: ParsedTaskQuery): boolean {
  if (
    query.scope === 'pr' ||
    query.state === 'merged' ||
    query.draft ||
    query.reviewRequested !== null ||
    query.reviewedBy !== null
  ) {
    return false
  }
  if (query.assignee?.startsWith('@') || query.authors.some((author) => author.startsWith('@'))) {
    return false
  }
  const freeText = query.freeText.trim()
  if (!freeText) {
    return true
  }
  if (parseGitHubIssueOrPRLink(freeText)) {
    return false
  }
  for (const token of tokenizeTaskSearchQuery(freeText)) {
    if (token.grouped) {
      return false
    }
    const quoted = token.raw.startsWith('"') || token.raw.startsWith("'")
    if (quoted) {
      continue
    }
    if (
      BOOLEAN_OPERATORS.has(token.raw) ||
      token.raw.startsWith('-') ||
      UNQUOTED_QUALIFIER.test(token.raw)
    ) {
      return false
    }
  }
  return true
}

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) {
    return true
  }
  const prev = text.charCodeAt(index - 1)
  return !((prev >= 48 && prev <= 57) || (prev >= 65 && prev <= 90) || (prev >= 97 && prev <= 122))
}

function fuzzySubsequenceScore(needle: string, haystack: string): number {
  if (needle.length < 2 || needle.length > haystack.length) {
    return 0
  }
  let needleIndex = 0
  let firstMatch = -1
  let lastMatch = -1
  let consecutiveBonus = 0
  let boundaryBonus = 0
  let previousMatch = -2

  for (let i = 0; i < haystack.length && needleIndex < needle.length; i += 1) {
    if (haystack[i] === needle[needleIndex]) {
      if (firstMatch === -1) {
        firstMatch = i
      }
      if (i === previousMatch + 1) {
        consecutiveBonus += 6
      }
      if (isWordBoundary(haystack, i)) {
        boundaryBonus += 10
      }
      previousMatch = i
      lastMatch = i
      needleIndex += 1
    }
  }
  if (needleIndex !== needle.length) {
    return 0
  }
  const span = Math.max(1, lastMatch - firstMatch + 1)
  const density = Math.round((needle.length / span) * 40)
  return 20 + density + Math.min(consecutiveBonus, 30) + Math.min(boundaryBonus, 30)
}

function parseIssueNumberToken(token: string): number | null {
  const match = /^#?(\d+)$/.exec(token)
  if (!match) {
    return null
  }
  const parsed = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

type SearchTerm = {
  value: string
  quoted: boolean
}

function scoreTokenMatch(
  term: SearchTerm,
  item: MainWorkItem,
  titleLower: string,
  labelsLower: readonly string[],
  authorLower: string,
  assigneeLoginsLower: readonly string[]
): number {
  const token = term.value
  if (!term.quoted) {
    const issueNumber = parseIssueNumberToken(token)
    if (issueNumber !== null && item.number === issueNumber) {
      return 1000
    }
  }

  const titleAt = titleLower.indexOf(token)
  if (titleAt !== -1) {
    const boundary = isWordBoundary(titleLower, titleAt) ? 50 : 0
    const prefix = titleAt === 0 ? 30 : 0
    return 200 + boundary + prefix
  }

  const numberText = `#${item.number}`
  if (numberText.includes(token)) {
    return 160
  }

  if (labelsLower.some((label) => label === token)) {
    return 150
  }
  if (labelsLower.some((label) => label.includes(token))) {
    return 120
  }
  if (authorLower && authorLower.includes(token)) {
    return 110
  }
  if (assigneeLoginsLower.some((login) => login.includes(token))) {
    return 110
  }

  // Quoted tokens require a contiguous substring match, never a fuzzy subsequence.
  if (term.quoted) {
    return 0
  }
  return fuzzySubsequenceScore(token, titleLower)
}

function matchesLabelFilter(itemLabels: ReadonlySet<string>, labelFilter: string): boolean {
  const lower = labelFilter.toLowerCase()
  if (itemLabels.has(lower)) {
    return true
  }
  // Matches task-query.ts / buildWorkItemSearch: comma-separated values without whitespace/quotes are OR alternatives.
  if (lower.includes(',') && !/[\s"]/.test(labelFilter)) {
    return lower
      .split(',')
      .map((part) => part.trim())
      .some((part) => part.length > 0 && itemLabels.has(part))
  }
  return false
}

function matchesStructuredFilters(item: MainWorkItem, query: ParsedTaskQuery): boolean {
  if (item.type !== 'issue') {
    return false
  }
  if (query.state === 'open' && item.state !== 'open') {
    return false
  }
  if (query.state === 'closed' && item.state !== 'closed') {
    return false
  }
  if (query.assignee) {
    const wanted = query.assignee.toLowerCase()
    const assignees = item.assignees ?? []
    if (!assignees.some((assignee) => assignee.login.toLowerCase() === wanted)) {
      return false
    }
  }
  if (query.authors.length > 0) {
    const itemAuthor = item.author?.toLowerCase() ?? ''
    if (!itemAuthor || !query.authors.some((author) => author.toLowerCase() === itemAuthor)) {
      return false
    }
  }
  if (query.labels.length > 0) {
    const itemLabels = new Set(item.labels.map((label) => label.toLowerCase()))
    if (!query.labels.every((label) => matchesLabelFilter(itemLabels, label))) {
      return false
    }
  }
  return true
}

export function filterAndRankCachedIssues(
  items: readonly MainWorkItem[],
  query: ParsedTaskQuery
): MainWorkItem[] {
  const filtered = items.filter((item) => matchesStructuredFilters(item, query))
  const freeText = query.freeText.trim()
  if (!freeText) {
    return sortWorkItemsByNumber(filtered)
  }

  const terms: SearchTerm[] = tokenizeTaskSearchQuery(freeText)
    .map((token) => ({
      value: token.value.trim().toLowerCase(),
      quoted: token.raw.startsWith('"') || token.raw.startsWith("'")
    }))
    .filter((term) => term.value.length > 0)
  if (terms.length === 0) {
    return sortWorkItemsByNumber(filtered)
  }

  const fullPhrase = terms.map((term) => term.value).join(' ')
  const ranked: { item: MainWorkItem; score: number }[] = []
  for (const item of filtered) {
    const titleLower = item.title.toLowerCase()
    const labelsLower = item.labels.map((label) => label.toLowerCase())
    const authorLower = item.author?.toLowerCase() ?? ''
    const assigneeLoginsLower = (item.assignees ?? []).map((assignee) =>
      assignee.login.toLowerCase()
    )

    let totalScore = 0
    let matchedAll = true
    for (const term of terms) {
      const tokenScore = scoreTokenMatch(
        term,
        item,
        titleLower,
        labelsLower,
        authorLower,
        assigneeLoginsLower
      )
      if (tokenScore <= 0) {
        matchedAll = false
        break
      }
      totalScore += tokenScore
    }
    if (!matchedAll) {
      continue
    }
    if (terms.length > 1 && titleLower.includes(fullPhrase)) {
      totalScore += 150
    }
    ranked.push({ item, score: totalScore })
  }

  ranked.sort((left, right) => right.score - left.score || right.item.number - left.item.number)
  return ranked.map((entry) => entry.item)
}
