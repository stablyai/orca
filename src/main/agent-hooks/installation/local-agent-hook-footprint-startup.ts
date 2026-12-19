const FISH_PREFIXES = new Set(['and', 'or', 'not', 'if', 'else', 'builtin', 'command'])
const FISH_QUERY_FLAGS = new Set(['--query', '--show', '--names', '--help'])

function hasFishSetWrite(line: string, vars: ReadonlySet<string>): boolean {
  if (!line.includes('set')) {
    return false
  }
  let state: 'cmd' | 'flags' | 'name' | 'skip' = 'cmd'
  let quote = ''
  let token = ''
  const flush = (): boolean => {
    const word = token
    token = ''
    if (!word || state === 'skip') {
      return false
    }
    if (state === 'cmd') {
      state = FISH_PREFIXES.has(word) ? 'cmd' : word === 'set' ? 'flags' : 'skip'
      return false
    }
    if (state === 'flags' && word.startsWith('-')) {
      const readOnly = word.startsWith('--') ? FISH_QUERY_FLAGS.has(word) : /[qSnh]/.test(word)
      state = word === '--' ? 'name' : readOnly ? 'skip' : 'flags'
      return false
    }
    state = 'skip'
    return vars.has(word.split('[', 1)[0])
  }
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '\\' && quote !== "'" && i + 1 < line.length) {
      i += 1
      token += line[i]
    } else if ((ch === "'" || ch === '"') && (!quote || quote === ch)) {
      quote = quote ? '' : ch
    } else if (!quote && (ch === ' ' || ch === '\t')) {
      if (flush()) {
        return true
      }
    } else if (!quote && (ch === ';' || ch === '&' || ch === '|' || ch === '(')) {
      if (flush()) {
        return true
      }
      state = 'cmd'
    } else {
      token += ch
    }
  }
  return flush()
}

function endsWithUnescapedBackslash(line: string): boolean {
  let count = 0
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i -= 1) {
    count += 1
  }
  return count % 2 === 1
}

export function createStartupAssignmentChecker(vars: readonly string[]): (text: string) => boolean {
  const varSet: ReadonlySet<string> = new Set(vars)
  const names = vars.join('|')
  const posixWriteRe = new RegExp(
    `(?:^|[^A-Za-z0-9_$-=])(?:${names})\\+?=(?!=)|\\$\\{(?:${names}):?=`
  )
  const matches = (line: string): boolean =>
    posixWriteRe.test(line) || hasFishSetWrite(line, varSet)
  return (text: string): boolean => {
    let pending = ''
    for (const rawLine of text.split('\n')) {
      const raw = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      const trimmed = raw.trimStart()
      if (!pending && (!trimmed || trimmed.startsWith('#'))) {
        continue
      }
      if (trimmed && !trimmed.startsWith('#') && matches(trimmed)) {
        return true
      }
      if (endsWithUnescapedBackslash(raw)) {
        pending += raw.slice(0, -1)
        continue
      }
      if (pending) {
        const joined = pending + raw
        pending = ''
        if (matches(joined)) {
          return true
        }
      }
    }
    return pending ? matches(pending) : false
  }
}
