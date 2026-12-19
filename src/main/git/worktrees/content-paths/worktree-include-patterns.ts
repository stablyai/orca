import { isAbsolute } from 'node:path'

/** One ordered .worktreeinclude line, matched segment by segment; never compiled to a RegExp. */
export type IncludeRule = {
  negated: boolean
  dirOnly: boolean
  // A whole-segment "**" matches zero or more segments (one or more when it is the last segment).
  segments: string[]
}

export type ParsedIncludeLine =
  | { kind: 'literal'; path: string }
  | { kind: 'pattern'; rule: IncludeRule }
  | { kind: 'rejected'; reason: string }

const GLOBSTAR = '**'

function hasUnsafeSegments(segments: string[]): boolean {
  return segments.some((segment) => segment === '' || segment === '.' || segment === '..')
}

/** Returns null for blank lines and comments. Literal lines keep their historical normalization. */
export function parseIncludeLine(rawLine: string): ParsedIncludeLine | null {
  const line = rawLine.trim()
  if (!line || line.startsWith('#')) {
    return null
  }
  const negated = line.startsWith('!')
  if (!negated && !line.includes('*') && !line.includes('?')) {
    const path = line.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    return path ? { kind: 'literal', path } : null
  }
  return parsePatternLine(negated ? line.slice(1) : line, negated)
}

function parsePatternLine(body: string, negated: boolean): ParsedIncludeLine {
  if (body.includes('[') || body.includes('\\')) {
    return { kind: 'rejected', reason: 'character classes and backslash escapes are not supported' }
  }
  if (/^[A-Za-z]:/.test(body) || body.startsWith('//')) {
    return { kind: 'rejected', reason: 'absolute paths are not supported' }
  }
  const dirOnly = body.endsWith('/')
  const trimmed = body.replace(/^\.\//, '').replace(/\/+$/, '')
  const anchoredByLeadingSlash = trimmed.startsWith('/')
  const segments = (anchoredByLeadingSlash ? trimmed.slice(1) : trimmed).split('/')
  if (segments.length === 1 && segments[0] === '') {
    return { kind: 'rejected', reason: 'empty pattern' }
  }
  if (hasUnsafeSegments(segments) || segments[0] === '.git') {
    return { kind: 'rejected', reason: 'unsafe path segment' }
  }
  const hasInnerSlash = segments.length > 1
  const anchored = anchoredByLeadingSlash || hasInnerSlash
  return {
    kind: 'pattern',
    rule: { negated, dirOnly, segments: anchored ? segments : [GLOBSTAR, ...segments] }
  }
}

export function isSafeIncludePath(relativePath: string): boolean {
  if (!relativePath || isAbsolute(relativePath)) {
    return false
  }
  const segments = relativePath.split('/')
  return !segments.includes('..') && !segments.includes('') && segments[0] !== '.git'
}

export function literalIncludeRule(path: string): IncludeRule {
  return { negated: false, dirOnly: false, segments: path.split('/') }
}

function falseRow(length: number): boolean[] {
  return Array.from({ length }, () => false)
}

/** Linear two-pointer wildcard match of one path segment; "*" spans any run, "?" one character. */
function matchSegment(pattern: string, text: string): boolean {
  let p = 0
  let t = 0
  let starP = -1
  let starT = 0
  while (t < text.length) {
    const ch = pattern[p]
    if (p < pattern.length && ch !== '*' && (ch === '?' || ch === text[t])) {
      p++
      t++
    } else if (ch === '*') {
      starP = p++
      starT = t
    } else if (starP !== -1) {
      p = starP + 1
      t = ++starT
    } else {
      return false
    }
  }
  while (pattern[p] === '*') {
    p++
  }
  return p === pattern.length
}

/** Bottom-up table over (pattern segment, path segment): O(pattern segments x path segments). */
function matchesPath(rule: IncludeRule, pathSegments: string[], isDirectory: boolean): boolean {
  if (rule.dirOnly && !isDirectory) {
    return false
  }
  const pattern = rule.segments
  const P = pattern.length
  const S = pathSegments.length
  const table: boolean[][] = Array.from({ length: P + 1 }, () => falseRow(S + 1))
  table[P][S] = true
  for (let pi = P - 1; pi >= 0; pi--) {
    const segment = pattern[pi]
    for (let si = S; si >= 0; si--) {
      if (segment === GLOBSTAR) {
        table[pi][si] = pi === P - 1 ? si < S : table[pi + 1][si] || (si < S && table[pi][si + 1])
      } else {
        table[pi][si] = si < S && matchSegment(segment, pathSegments[si]) && table[pi + 1][si + 1]
      }
    }
  }
  return table[0][0]
}

/** One gitignore-style step: the last matching rule wins, otherwise the parent's verdict applies. */
export function stepInclusion(
  rules: IncludeRule[],
  segments: string[],
  isDirectory: boolean,
  parentIncluded: boolean
): boolean {
  for (let i = rules.length - 1; i >= 0; i--) {
    if (matchesPath(rules[i], segments, isDirectory)) {
      return !rules[i].negated
    }
  }
  return parentIncluded
}

/** Verdict for a path whose ancestors are all directories, folded from the repo root down. */
export function isPathIncluded(
  rules: IncludeRule[],
  segments: string[],
  isDirectory: boolean
): boolean {
  let included = false
  for (let depth = 1; depth <= segments.length; depth++) {
    const isLast = depth === segments.length
    included = stepInclusion(rules, segments.slice(0, depth), isLast ? isDirectory : true, included)
  }
  return included
}

/** Pattern states left after consuming the directory segments as a prefix of the rule. */
function prefixStates(rule: IncludeRule, dirSegments: string[]): boolean[][] {
  const pattern = rule.segments
  const P = pattern.length
  // states[consumedByNamedSegment][patternIndex]
  let states: boolean[][] = [falseRow(P + 1), falseRow(P + 1)]
  states[0][0] = true
  const closeOverGlobstars = (): void => {
    for (const flag of [0, 1]) {
      for (let pi = 0; pi < P - 1; pi++) {
        if (states[flag][pi] && pattern[pi] === GLOBSTAR) {
          states[flag][pi + 1] = true
        }
      }
    }
  }
  for (const dirSegment of dirSegments) {
    closeOverGlobstars()
    const next: boolean[][] = [falseRow(P + 1), falseRow(P + 1)]
    for (const flag of [0, 1]) {
      for (let pi = 0; pi < P; pi++) {
        if (!states[flag][pi]) {
          continue
        }
        if (pattern[pi] === GLOBSTAR) {
          next[flag][pi] = true
        } else if (matchSegment(pattern[pi], dirSegment)) {
          next[1][pi + 1] = true
        }
      }
    }
    states = next
  }
  closeOverGlobstars()
  return states
}

function hasRemainingPattern(states: boolean[], patternLength: number): boolean {
  for (let pi = 0; pi < patternLength; pi++) {
    if (states[pi]) {
      return true
    }
  }
  return false
}

/** True when a positive rule names a path inside the directory, via at least one non-"**" segment. */
export function canDescendInto(rules: IncludeRule[], dirSegments: string[]): boolean {
  return rules.some(
    (rule) =>
      !rule.negated && hasRemainingPattern(prefixStates(rule, dirSegments)[1], rule.segments.length)
  )
}

/** True when a negation rule could match some path strictly inside the directory. */
export function mayNegateInside(rules: IncludeRule[], dirSegments: string[]): boolean {
  return rules.some((rule) => {
    if (!rule.negated) {
      return false
    }
    const states = prefixStates(rule, dirSegments)
    return (
      hasRemainingPattern(states[0], rule.segments.length) ||
      hasRemainingPattern(states[1], rule.segments.length)
    )
  })
}
