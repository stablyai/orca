type GlobSegmentToken =
  | { kind: 'star' }
  | { kind: 'any' }
  | { kind: 'char'; value: string }
  | { kind: 'class'; negated: boolean; chars: Set<string>; ranges: [string, string][] }

export function normalizePiSkillPattern(pattern: string): string {
  return pattern.trim().replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\.\//, '')
}

// Settings strings are untrusted and matching runs synchronously, so parsing work stays bounded.
const MAX_PI_GLOB_SEGMENT_LENGTH = 1_024
const MAX_PI_BRACE_EXPANSIONS = 64
const tokenCache = new Map<string, GlobSegmentToken[] | null>()
const braceCache = new Map<string, string[]>()

function tokenizeGlobSegment(segment: string): GlobSegmentToken[] | null {
  let cached = tokenCache.get(segment)
  if (cached === undefined) {
    cached = segment.length > MAX_PI_GLOB_SEGMENT_LENGTH ? null : tokenize(segment)
    if (tokenCache.size >= 512) {
      tokenCache.clear()
    }
    tokenCache.set(segment, cached)
  }
  return cached
}

function tokenize(segment: string): GlobSegmentToken[] {
  const tokens: GlobSegmentToken[] = []
  // One right-to-left pass, so unmatched brackets never rescan the suffix.
  const nextClose: number[] = Array.from({ length: segment.length })
  for (let k = segment.length - 1, close = -1; k >= 0; k--) {
    nextClose[k] = close
    if (segment[k] === ']') {
      close = k
    }
  }
  let i = 0
  while (i < segment.length) {
    const ch = segment[i]
    if (ch === '*') {
      if (tokens.at(-1)?.kind !== 'star') {
        tokens.push({ kind: 'star' })
      }
      i++
      continue
    }
    if (ch === '?') {
      tokens.push({ kind: 'any' })
      i++
      continue
    }
    if (ch === '[') {
      const closeIndex = nextClose[i]
      if (closeIndex > i + 1) {
        const body = segment.slice(i + 1, closeIndex)
        const negated = body.startsWith('!') || body.startsWith('^')
        const content = negated ? body.slice(1) : body
        if (content.length > 0) {
          const chars = new Set<string>()
          const ranges: [string, string][] = []
          let valid = true
          for (let j = 0; j < content.length; j++) {
            if (j + 2 < content.length && content[j + 1] === '-') {
              const lo = content[j]
              const hi = content[j + 2]
              if (lo > hi) {
                valid = false
                break
              }
              ranges.push([lo, hi])
              j += 2
            } else {
              chars.add(content[j])
            }
          }
          if (valid) {
            tokens.push({ kind: 'class', negated, chars, ranges })
            i = closeIndex + 1
            continue
          }
        }
      }
    }
    tokens.push({ kind: 'char', value: ch })
    i++
  }
  return tokens
}

function matchGlobToken(token: GlobSegmentToken, ch: string): boolean {
  switch (token.kind) {
    case 'any':
      return true
    case 'char':
      return token.value === ch
    case 'class': {
      const inSet = token.chars.has(ch) || token.ranges.some(([lo, hi]) => ch >= lo && ch <= hi)
      return token.negated ? !inSet : inSet
    }
    case 'star':
      return false
  }
}

export function matchGlobSegment(pattern: string, target: string): boolean {
  const tokens = tokenizeGlobSegment(pattern)
  if (!tokens) {
    return false
  }
  let pi = 0
  let ti = 0
  let starPi = -1
  let starTi = 0
  while (ti < target.length) {
    if (pi < tokens.length && tokens[pi].kind === 'star') {
      starPi = pi++
      starTi = ti
    } else if (pi < tokens.length && matchGlobToken(tokens[pi], target[ti])) {
      pi++
      ti++
    } else if (starPi !== -1) {
      pi = starPi + 1
      ti = ++starTi
    } else {
      return false
    }
  }
  while (pi < tokens.length && tokens[pi].kind === 'star') {
    pi++
  }
  return pi === tokens.length
}

// Node's fs.globSync, which expands manifest globs, ignores case on macOS and Windows.
export const PI_MANIFEST_GLOB_NOCASE = process.platform === 'darwin' || process.platform === 'win32'

export function matchesPiSkillGlob(pattern: string, target: string, nocase = false): boolean {
  const fold = (value: string): string => (nocase ? value.toLowerCase() : value)
  const cleanPattern = fold(normalizePiSkillPattern(pattern))
  const cleanTarget = fold(normalizePiSkillPattern(target))
  const patternSegs = cleanPattern ? cleanPattern.split('/') : []
  const targetSegs = cleanTarget ? cleanTarget.split('/') : []
  let pi = 0
  let ti = 0
  let starPi = -1
  let starTi = 0
  while (ti < targetSegs.length) {
    if (pi < patternSegs.length && patternSegs[pi] === '**') {
      starPi = pi++
      starTi = ti
    } else if (pi < patternSegs.length && matchGlobSegment(patternSegs[pi], targetSegs[ti])) {
      pi++
      ti++
    } else if (starPi !== -1) {
      pi = starPi + 1
      ti = ++starTi
    } else {
      return false
    }
  }
  while (pi < patternSegs.length && patternSegs[pi] === '**') {
    pi++
  }
  return pi === patternSegs.length
}

/** Pi's matchesAnyPattern for one skill folder: its SKILL.md or the folder, as a path or a name. */
export function matchesPiSkillPattern(
  skillDir: { rel: string; absolute: string; name: string },
  patterns: readonly string[]
): boolean {
  const { rel, absolute, name } = skillDir
  const skillFile = rel ? `${rel}/SKILL.md` : 'SKILL.md'
  const candidates = [skillFile, 'SKILL.md', `${absolute}/SKILL.md`, rel, name, absolute]
  return patterns.some((pattern) =>
    expandBraces(normalizePiSkillPattern(pattern)).some(
      (clean) =>
        Boolean(clean) && candidates.some((target) => target && matchesPiSkillGlob(clean, target))
    )
  )
}

/** minimatch's `{a,b}` alternatives; a group without a top-level comma stays literal. */
export function expandBraces(pattern: string): string[] {
  // The length cap bounds the per-brace suffix scans below.
  if (pattern.length > MAX_PI_GLOB_SEGMENT_LENGTH || !pattern.includes('{')) {
    return [pattern]
  }
  const cached = braceCache.get(pattern)
  if (cached) {
    return cached
  }
  const results: string[] = []
  const expand = (value: string): void => {
    if (results.length >= MAX_PI_BRACE_EXPANSIONS) {
      return
    }
    for (let open = value.indexOf('{'); open !== -1; open = value.indexOf('{', open + 1)) {
      const alternatives: string[] = []
      let depth = 0
      let start = open + 1
      for (let i = open + 1; i < value.length; i++) {
        const ch = value[i]
        if (ch === '{') {
          depth++
        } else if (ch === ',' && depth === 0) {
          alternatives.push(value.slice(start, i))
          start = i + 1
        } else if (ch === '}' && depth-- === 0) {
          if (alternatives.length > 0) {
            alternatives.push(value.slice(start, i))
            for (const alternative of alternatives) {
              expand(value.slice(0, open) + alternative + value.slice(i + 1))
            }
            return
          }
          break
        }
      }
    }
    results.push(value)
  }
  expand(pattern)
  if (braceCache.size >= 512) {
    braceCache.clear()
  }
  braceCache.set(pattern, results)
  return results
}
