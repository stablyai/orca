export type SearchSection = { id?: string; heading?: string; text: string }

export type SearchPage = {
  url: string
  title: string
  description: string
  breadcrumbs: string[]
  keywords: string[]
  sections: SearchSection[]
}

export type SearchHit = {
  url: string
  title: string
  breadcrumbs: string[]
  snippet: string
  sections: { url: string; heading: string; snippet: string }[]
}

export type SearchResults = { hits: SearchHit[]; matchedWords: ReadonlySet<string> }

type TermCounts = Map<string, number>

type IndexedSection = SearchSection & { headingTerms: TermCounts; textTerms: TermCounts }

type IndexedPage = {
  page: SearchPage
  compactTitle: string
  titleTerms: TermCounts
  /** The page's own topic from its URL, e.g. `plugin` for `/docs/plugins/overview`. */
  topicTerms: TermCounts
  /** Page-level fields other than the title, with how much a match in each is worth. */
  fields: [terms: TermCounts, weight: number][]
  sections: IndexedSection[]
}

export type SearchIndex = { pages: IndexedPage[]; pageCountByTerm: TermCounts }

/** Index terms a query token matches, with match quality from 0 to 1. */
type TokenMatch = { qualityByTerm: Map<string, number>; rarity: number }

const MAX_PAGES = 8
const MAX_SECTIONS_PER_PAGE = 3
/** Drops passing mentions when a page is clearly about the query. */
const MIN_RELATIVE_SCORE = 0.05
const SNIPPET_LENGTH = 150
const TITLE_WEIGHT = 12
const HEADING_WEIGHT = 5
const TEXT_WEIGHT = 3

export const WORD_PATTERN = /[\p{L}\p{N}]+/gu

const SYNONYMS = new Map<string, string[]>(
  Object.entries({
    hotkey: ['shortcut'],
    keybinding: ['shortcut'],
    keybind: ['shortcut'],
    extension: ['plugin'],
    addon: ['plugin'],
    login: ['account'],
    phone: ['mobile'],
    ios: ['mobile'],
    iphone: ['mobile'],
    pr: ['review', 'pull'],
    cron: ['automation', 'scheduled'],
    env: ['environment']
  })
)

export function normalizeTerm(word: string): string {
  const term = word.toLowerCase()
  if (term.length > 4 && term.endsWith('ies')) {
    return `${term.slice(0, -3)}y`
  }
  if (term.length > 3 && /[^sui]s$/.test(term)) {
    return term.slice(0, -1)
  }
  return term
}

function toTerms(text: string): string[] {
  return (text.match(WORD_PATTERN) ?? []).map(normalizeTerm)
}

const STOP_WORDS = new Set(
  toTerms(
    'a an and are be can do does for from how i in is it my of on or orca the to what when where which with you your'
  )
)

function countTerms(text: string): TermCounts {
  const counts: TermCounts = new Map()
  for (const term of toTerms(text)) {
    counts.set(term, (counts.get(term) ?? 0) + 1)
  }
  return counts
}

function compact(text: string): string {
  return toTerms(text).join('')
}

export function buildSearchIndex(pages: SearchPage[]): SearchIndex {
  const pageCountByTerm: TermCounts = new Map()
  const indexed = pages.map((page): IndexedPage => {
    const titleTerms = countTerms(page.title)
    for (const word of STOP_WORDS) {
      titleTerms.delete(word)
    }
    const topic = page.url
      .replace('/docs', '')
      .replace(/\/overview$/, '')
      .split('/')
      .at(-1)
    const topicTerms = countTerms(topic ?? '')
    const fields: IndexedPage['fields'] = [
      [countTerms(page.keywords.join(' ')), 6],
      [countTerms(page.url.replace('/docs', '')), 5],
      [countTerms(page.description), 4],
      [countTerms(page.breadcrumbs.join(' ')), 3]
    ]
    const sections = page.sections.map((section) => ({
      ...section,
      headingTerms: countTerms(section.heading ?? ''),
      textTerms: countTerms(section.text)
    }))
    const pageTerms = new Set(
      [
        titleTerms,
        ...fields.map(([terms]) => terms),
        ...sections.flatMap((section) => [section.headingTerms, section.textTerms])
      ].flatMap((terms) => [...terms.keys()])
    )
    for (const term of pageTerms) {
      pageCountByTerm.set(term, (pageCountByTerm.get(term) ?? 0) + 1)
    }
    return { page, compactTitle: compact(page.title), titleTerms, topicTerms, fields, sections }
  })
  return { pages: indexed, pageCountByTerm }
}

/** Whether one insertion, deletion, substitution or adjacent swap turns `a` into `b`. */
function isOneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) {
    return false
  }
  let start = 0
  while (start < a.length && a[start] === b[start]) {
    start += 1
  }
  const restA = a.slice(start)
  const restB = b.slice(start)
  return (
    restA.slice(1) === restB.slice(1) ||
    restA.slice(1) === restB ||
    restA === restB.slice(1) ||
    (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
  )
}

function matchToken(index: SearchIndex, token: string): TokenMatch {
  const qualityByTerm = new Map<string, number>()
  const vocabulary = index.pageCountByTerm
  for (const term of vocabulary.keys()) {
    if (term === token) {
      qualityByTerm.set(term, 1)
    } else if (token.length > 1 && term.startsWith(token)) {
      qualityByTerm.set(term, 0.4 + 0.4 * (token.length / term.length))
    }
  }
  for (const synonym of SYNONYMS.get(token) ?? []) {
    if (vocabulary.has(synonym)) {
      qualityByTerm.set(synonym, 0.7)
    }
  }
  // Typo matching only kicks in when nothing else matches, so correct queries stay precise.
  if (qualityByTerm.size === 0 && token.length > 3) {
    for (const term of vocabulary.keys()) {
      if (isOneEditApart(token, term)) {
        qualityByTerm.set(term, 0.6)
      } else if (isOneEditApart(token, term.slice(0, token.length))) {
        qualityByTerm.set(term, 0.4)
      }
    }
  }
  let pageCount = 1
  for (const term of qualityByTerm.keys()) {
    pageCount = Math.max(pageCount, vocabulary.get(term) ?? 0)
  }
  return { qualityByTerm, rarity: Math.log(1 + index.pages.length / pageCount) }
}

function bestQuality(terms: TermCounts, match: TokenMatch): number {
  let best = 0
  for (const [term, quality] of match.qualityByTerm) {
    if (quality > best && terms.has(term)) {
      best = quality
    }
  }
  return best
}

function textScore(terms: TermCounts, match: TokenMatch): number {
  let frequency = 0
  for (const [term, quality] of match.qualityByTerm) {
    frequency += (terms.get(term) ?? 0) * quality
  }
  return (TEXT_WEIGHT * frequency) / (frequency + 1.5)
}

function scoreSection(section: IndexedSection, matches: TokenMatch[]) {
  let score = 0
  let matched = 0
  for (const match of matches) {
    const tokenScore =
      HEADING_WEIGHT * bestQuality(section.headingTerms, match) +
      textScore(section.textTerms, match)
    if (tokenScore > 0) {
      matched += 1
      score += tokenScore * match.rarity
    }
  }
  return { section, matched, score: score * (matched / matches.length) }
}

/** How much of `terms` the query accounts for, from 0 to 1. */
function coverage(terms: TermCounts, matches: TokenMatch[]): number {
  let covered = 0
  for (const term of terms.keys()) {
    covered += Math.max(0, ...matches.map((match) => match.qualityByTerm.get(term) ?? 0))
  }
  return covered / Math.max(1, terms.size)
}

function scorePage(indexed: IndexedPage, matches: TokenMatch[], compactQuery: string) {
  const sections = indexed.sections.map((section) => scoreSection(section, matches))
  let score = 0
  let matched = 0
  for (const match of matches) {
    let tokenScore = TITLE_WEIGHT * bestQuality(indexed.titleTerms, match)
    for (const [terms, weight] of indexed.fields) {
      tokenScore += weight * bestQuality(terms, match)
    }
    const inSections = indexed.sections.some(
      (section) => bestQuality(section.headingTerms, match) || bestQuality(section.textTerms, match)
    )
    if (tokenScore > 0 || inSections) {
      matched += 1
      score += tokenScore * match.rarity
    }
  }
  // Only the best section counts, so long reference pages don't win on volume.
  score += Math.max(0, ...sections.map((section) => section.score))

  const topicShare =
    matches.filter((match) => bestQuality(indexed.topicTerms, match) > 0).length / matches.length
  score *=
    1 + coverage(indexed.titleTerms, matches) + coverage(indexed.topicTerms, matches) * topicShare
  if (compactQuery.length > 3 && indexed.compactTitle.includes(compactQuery)) {
    score += TITLE_WEIGHT
  }
  return { indexed, sections, matched, score }
}

function makeSnippet(text: string, matchedWords: ReadonlySet<string>): string {
  if (text.length <= SNIPPET_LENGTH) {
    return text
  }
  let matchStart = 0
  for (const word of text.matchAll(WORD_PATTERN)) {
    if (matchedWords.has(normalizeTerm(word[0]))) {
      matchStart = word.index
      break
    }
  }
  let start = 0
  if (matchStart > 60) {
    const sentence = text.lastIndexOf('. ', matchStart)
    start = sentence >= matchStart - 60 ? sentence + 2 : text.indexOf(' ', matchStart - 40) + 1
  }
  const end = text.length - start <= SNIPPET_LENGTH ? text.length : start + SNIPPET_LENGTH
  const cut = end === text.length ? end : Math.max(text.lastIndexOf(' ', end), start + 1)
  return `${start > 0 ? '…' : ''}${text.slice(start, cut)}${cut < text.length ? '…' : ''}`
}

export function searchDocs(index: SearchIndex, query: string): SearchResults {
  const allTokens = [...new Set(toTerms(query))]
  const meaningful = allTokens.filter((token) => !STOP_WORDS.has(token))
  const tokens = meaningful.length > 0 ? meaningful : allTokens
  if (tokens.length === 0) {
    return { hits: [], matchedWords: new Set() }
  }

  const matches = tokens.map((token) => matchToken(index, token))
  const matchedWords = new Set(matches.flatMap((match) => [...match.qualityByTerm.keys()]))
  const scored = index.pages.map((page) => scorePage(page, matches, tokens.join('')))
  // Prefer pages containing every word; fall back to the closest partial matches.
  const mostMatched = Math.max(0, ...scored.map((page) => page.matched))
  const candidates = scored
    .filter((page) => page.score > 0 && page.matched === mostMatched)
    .sort((a, b) => b.score - a.score)
  const bestScore = candidates[0]?.score ?? 0
  const ranked = candidates
    .filter((page) => page.score >= bestScore * MIN_RELATIVE_SCORE)
    .slice(0, MAX_PAGES)

  const hits = ranked.map(({ indexed: { page }, sections }): SearchHit => {
    const matchedSections = sections.filter(({ section, score }) => section.id && score > 0)
    const mostMatchedInSection = Math.max(0, ...matchedSections.map((section) => section.matched))
    return {
      url: page.url,
      title: page.title,
      breadcrumbs: page.breadcrumbs,
      snippet: page.description,
      sections: matchedSections
        .filter(({ matched }) => matched === mostMatchedInSection)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_SECTIONS_PER_PAGE)
        .map(({ section }) => ({
          url: `${page.url}#${section.id}`,
          heading: section.heading ?? '',
          snippet: makeSnippet(section.text, matchedWords)
        }))
    }
  })
  return { hits, matchedWords }
}
