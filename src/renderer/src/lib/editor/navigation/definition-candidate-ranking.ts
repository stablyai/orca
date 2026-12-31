import type { SearchFileResult, SearchOptions } from '#shared/file-search/code-search-types'
import { escapeRegex } from '#shared/text/regex-escaping'
import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import { areSameFilePaths } from './same-file-paths'
import {
  resolveGrammarForFile,
  type GrammarSpec,
  type LanguageFamilyId
} from './language-grammar-registry'

export { areSameFilePaths }

const IMPLEMENTATION_PENALTY_PATTERN =
  /(?:^|\/)(?:__tests__|__mocks__|tests?|specs?|fixtures?|mocks?|stories)\/|\.(?:test|spec|stories|mock)\.[^/]+$/i
const TYPE_DECL_PENALTY_PATTERN = /\.d\.[^/]+$/i
const RIPGREP_GLOB_META_PATTERN = /[*?[\]{}!,\\]/
const VARIABLE_KEYWORDS = 'const|let|var'
const NAMED_BLOCK_KEYWORDS =
  'function|class|interface|type|enum|def|func|fn|struct|trait|mod|module|namespace|record|typedef|define'
export const DECLARATION_KEYWORDS = `${NAMED_BLOCK_KEYWORDS}|${VARIABLE_KEYWORDS}`
const MEMBER_MODIFIERS = 'public|private|protected|internal|static|override|virtual|abstract|async'
/** Declarations are far rarer than uses, so they can afford the full result cap of the host. */
export const MAX_DECLARATION_RESULTS = 2_000

// A Go const group can omit both the type and value after the first entry.
export function buildGoGroupEntryPattern(name: string): string {
  return `^\\s+(${name})(?:[ \\t]+[\\w.]+)?\\s*(?:$|//|=(?:[^=]|$))`
}

// A Rust trait's associated constants are indented and have no visibility modifier.
export function buildRustConstPattern(name: string): string {
  return `^\\s+const\\s+(${name})\\s*:`
}

/** Regex source, for ripgrep and JavaScript, for lines that declare `name` (also a source). */
export function buildDeclarationPattern(
  name: string,
  family?: LanguageFamilyId,
  boundary: 'word' | 'delimiter' = 'word'
): string {
  const beforeKeyword = boundary === 'delimiter' ? '(?:^|\\W)' : '\\b'
  const afterKeyword = boundary === 'delimiter' ? '(?:$|\\W)' : '\\b'
  // An indented const, let or var is mostly a local, and those would fill the cap again.
  // A generator's `*` may touch `function`, the name or both.
  const keyword = `(?:${beforeKeyword}(?:function\\s*\\*\\s*|(?:${NAMED_BLOCK_KEYWORDS})\\s+)|(?:^|\\S\\s+)(?:${VARIABLE_KEYWORDS})\\s+)`
  const ownerOrReceiver = '(?:[\\w:.]*[:.]|\\([^)\\n]{0,160}\\)\\s*)?'
  const typeParameters = '(?:<[^()\\n]{0,160}>)?'
  const returnType = '(?::(?:[^;=\\n]|=>){0,160})?'
  const modifiersAndType = `${beforeKeyword}(?:${MEMBER_MODIFIERS})\\s(?:[^:;=(){}\\n]{0,160}[^\\w$.])?`
  // Not `[ \t]*` before the name: ripgrep expands it, loses its literal prefilter and takes 15 s.
  const alternatives = [`${keyword}${ownerOrReceiver}(${name})(?::?$|:?[^\\w$:])`]
  if (!family || family === 'rust') {
    alternatives.push(`${beforeKeyword}macro_rules!\\s*(${name})(?:$|[^\\w$])`)
  }
  // In Python this shape is a call: `async with name(`.
  if (family !== 'python') {
    alternatives.push(
      `${modifiersAndType}(${name})${typeParameters}\\s*(?:[(;=:]|\\{\\s*(?:get|set|init)${afterKeyword})`
    )
  }
  // In Ruby this shape is a call with a block.
  if (family !== 'ruby') {
    alternatives.push(
      `^\\s*(?:(?:get|set)\\s+)?\\*?(${name})${typeParameters}\\s*\\([^)\\n]{0,160}\\)\\s*${returnType}\\{`
    )
  }
  // A C function or method, whose brace may be on the next line. Elsewhere this shape is a call.
  if (!family || family === 'cpp') {
    alternatives.push(`^\\w[^;=(){}\\n]{0,160}[^\\w$.](${name})\\s*\\([^;\\n]*$`)
  }
  return alternatives.join('|')
}

export function declarationSearches(
  textSearch: SearchOptions,
  family: LanguageFamilyId
): [SearchOptions, ...SearchOptions[]] {
  const name = escapeRegex(textSearch.query)
  const keywords = {
    ...textSearch,
    query: buildDeclarationPattern(name, family),
    useRegex: true,
    wholeWord: false,
    maxResults: MAX_DECLARATION_RESULTS
  }
  // Function-local constants must not crowd out a public constant.
  if (family === 'rust') {
    return [keywords, { ...keywords, query: buildRustConstPattern(name) }]
  }
  // Ordinary writes can fill the result cap. Let keyword declarations go first.
  return family === 'go'
    ? [keywords, { ...keywords, query: buildGoGroupEntryPattern(name) }]
    : [keywords]
}

/** Returns the paths of files with a search snippet that matches a declaration pattern. */
export async function findDeclaringFilePaths(
  files: readonly SearchFileResult[],
  pattern: string
): Promise<string[]> {
  const declaration = new RegExp(pattern)
  return files
    .filter((file) => file.matches.some((match) => declaration.test(match.lineContent)))
    .map((file) => file.filePath)
}

/** Returns an anchored ripgrep exclude pattern for a worktree-relative path, or undefined if it contains glob metacharacters (filtered in JS instead for Windows/POSIX safety). */
export function buildRipgrepExcludePattern(
  relativePath: string,
  worktreePath: string
): string | undefined {
  const normalized = normalizeRelativePath(relativePath, worktreePath)
  if (!normalized || RIPGREP_GLOB_META_PATTERN.test(normalized)) {
    return undefined
  }
  return `/${normalized}`
}

/** Folds case and word separators so `UserService` equals `user_service`. */
export function foldNameSeparators(name: string): string {
  return name.toLowerCase().replace(/[-_]/g, '')
}

/** Scores cross-file candidate files so nearby implementation files rank ahead of tests and mocks. */
function scoreCandidateFile(candidateRel: string, currentRel: string, symbolName: string): number {
  let score = 0
  const candLower = candidateRel.toLowerCase()
  const symLower = symbolName.toLowerCase()
  const baseName = candLower.slice(candLower.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')

  if (baseName === symLower || foldNameSeparators(baseName) === foldNameSeparators(symLower)) {
    score += 40
  } else if (baseName.includes(symLower)) {
    score += 18
  }

  const curParts = currentRel.split('/').slice(0, -1)
  const candParts = candidateRel.split('/').slice(0, -1)
  let shared = 0
  while (
    shared < curParts.length &&
    shared < candParts.length &&
    curParts[shared] === candParts[shared]
  ) {
    shared += 1
  }
  score += shared * 10
  if (shared === curParts.length && shared === candParts.length) {
    score += 15
  }

  if (IMPLEMENTATION_PENALTY_PATTERN.test(candidateRel)) {
    score -= 35
  }
  if (TYPE_DECL_PENALTY_PATTERN.test(candidateRel)) {
    score -= 10
  }
  return score
}

type TimedLruCache<V> = {
  get: (key: string) => V | undefined
  set: (key: string, value: V) => void
  clear: () => void
}

export function createTimedLruCache<V>(maxEntries: number, ttlMs: number): TimedLruCache<V> {
  const entries = new Map<string, { expiresAt: number; value: V }>()
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) {
        return undefined
      }
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key)
        return undefined
      }
      // Refresh recency for true LRU eviction order.
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value) {
      entries.delete(key)
      const now = Date.now()
      if (entries.size >= maxEntries) {
        for (const [candidateKey, candidate] of entries) {
          if (candidate.expiresAt <= now) {
            entries.delete(candidateKey)
          }
        }
      }
      if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value
        if (oldestKey !== undefined) {
          entries.delete(oldestKey)
        }
      }
      entries.set(key, { expiresAt: now + ttlMs, value })
    },
    clear() {
      entries.clear()
    }
  }
}

type RankedCrossFileCandidate = {
  filePath: string
  relativePath: string
  grammar: GrammarSpec
  score: number
}

/** Filters ripgrep results to same-family files (excluding the active file) and returns the top-ranked candidates. */
export function selectRankedCrossFileCandidates(
  files: readonly SearchFileResult[],
  currentFilePath: string,
  currentRelativePath: string,
  worktreePath: string,
  family: LanguageFamilyId,
  symbolName: string,
  maxCandidates: number
): RankedCrossFileCandidate[] {
  const normalizedCurrentRel = normalizeRelativePath(currentRelativePath, worktreePath)
  return files
    .map((file) => {
      const normalizedRel = normalizeRelativePath(file.relativePath, worktreePath)
      if (
        areSameFilePaths(normalizedRel, normalizedCurrentRel, worktreePath) ||
        areSameFilePaths(file.filePath, currentFilePath, worktreePath)
      ) {
        return null
      }
      const candidateGrammar = resolveGrammarForFile(normalizedRel)
      if (!candidateGrammar || candidateGrammar.family !== family) {
        return null
      }
      return {
        filePath: file.filePath,
        relativePath: normalizedRel,
        grammar: candidateGrammar,
        score: scoreCandidateFile(normalizedRel, normalizedCurrentRel, symbolName)
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCandidates)
}

export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const workerCount = Math.min(concurrency, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await mapper(items[index])
      }
    })
  )
  return results
}
