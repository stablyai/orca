const STAR = 42
const QUESTION_MARK = 63

/** OpenSSH match_pattern glob (`*`, `?`); exact case, so callers normalize both sides when they want case-insensitive matching. */
export function matchesSshHostGlob(pattern: string, candidate: string): boolean {
  let p = 0
  let c = 0
  let lastStar = -1
  let starEnd = 0
  while (c < candidate.length) {
    const code = pattern.charCodeAt(p)
    if (code === STAR) {
      lastStar = p
      starEnd = c
      p += 1
    } else if (code === QUESTION_MARK || code === candidate.charCodeAt(c)) {
      p += 1
      c += 1
    } else if (lastStar !== -1) {
      // Why: only the last star needs to grow; a RegExp retries every star and can take seconds.
      starEnd += 1
      c = starEnd
      p = lastStar + 1
    } else {
      return false
    }
  }
  while (pattern.charCodeAt(p) === STAR) {
    p += 1
  }
  return p === pattern.length
}
