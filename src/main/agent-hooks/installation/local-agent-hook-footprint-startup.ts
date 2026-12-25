const HOME_ASSIGN_RE = /(?<!\$\{?)\bHOME\b["']?[ \t]*(?:\+?=|\[)|\$\{HOME:?=/
const HOME_DECL_RE = /\b(?:set|export|typeset|declare|local|readonly)\b/
const HOME_REF_FREE_RE = /(?<!\$\{?)\bHOME\b/

function endsWithUnescapedBackslash(line: string): boolean {
  let count = 0
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i -= 1) {
    count += 1
  }
  return count % 2 === 1
}

function joinContinuedLines(text: string): string {
  if (!text.includes('\\')) {
    return text
  }
  const out: string[] = []
  let pending: string[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (endsWithUnescapedBackslash(line)) {
      pending.push(line.slice(0, -1))
    } else if (pending.length > 0) {
      pending.push(line)
      out.push(pending.join(''))
      pending = []
    } else {
      out.push(line)
    }
  }
  if (pending.length > 0) {
    out.push(pending.join(''))
  }
  return out.join('\n')
}

function hasHomeWrite(joined: string): boolean {
  if (!joined.includes('HOME')) {
    return false
  }
  if (HOME_ASSIGN_RE.test(joined)) {
    return true
  }
  for (const line of joined.split('\n')) {
    if (!line.includes('HOME')) {
      continue
    }
    const decl = HOME_DECL_RE.exec(line)
    if (decl && HOME_REF_FREE_RE.test(line.slice(decl.index + decl[0].length))) {
      return true
    }
  }
  return false
}

// Names split by quote concatenation (e.g. "PI_CODING_"AGENT_DIR) are accepted as out of scope.
export function createStartupAssignmentChecker(vars: readonly string[]): (text: string) => boolean {
  const otherVars = vars.filter((name) => name !== 'HOME')
  const otherVarRe = otherVars.length > 0 ? new RegExp(`\\b(?:${otherVars.join('|')})\\b`) : null
  const watchHome = vars.includes('HOME')
  return (text: string): boolean => {
    const joined = joinContinuedLines(text)
    return Boolean(otherVarRe?.test(joined) || (watchHome && hasHomeWrite(joined)))
  }
}
