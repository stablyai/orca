function isLineTerminator(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029
}

/** OpenSSH match_pattern glob (`*`, `?`); exact case, so callers normalize both sides when they want case-insensitive matching. */
export function matchesSshHostGlob(pattern: string, candidate: string): boolean {
  let pi = 0
  let ci = 0
  let starPi = -1
  let starCi = 0
  const pLen = pattern.length
  const cLen = candidate.length

  while (ci < cLen) {
    const pc = pi < pLen ? pattern.charCodeAt(pi) : -1
    const cc = candidate.charCodeAt(ci)
    if (pc === 42) {
      starPi = pi++
      starCi = ci
    } else if (pc === cc || (pc === 63 && !isLineTerminator(cc))) {
      pi += 1
      ci += 1
    } else if (starPi !== -1 && !isLineTerminator(candidate.charCodeAt(starCi))) {
      pi = starPi + 1
      starCi += 1
      ci = starCi
    } else {
      return false
    }
  }
  while (pi < pLen && pattern.charCodeAt(pi) === 42) {
    pi += 1
  }
  return pi === pLen
}
