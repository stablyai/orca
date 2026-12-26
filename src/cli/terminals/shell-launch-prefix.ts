const ENV_FLAGS_WITH_VALUES = new Set(['-u', '--unset', '-C', '--chdir', '-P', '-a', '--argv0'])

export function tokenizeLeadingShellWords(command: string, limit: number): string[] {
  const tokens: string[] = []
  let current = ''
  let hasToken = false
  let quote: '"' | "'" | null = null

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        if (tokens.length >= limit) {
          return tokens
        }
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }

  if (hasToken && tokens.length < limit) {
    tokens.push(current)
  }
  return tokens
}

export function commandBasename(command: string): string {
  const normalized = command.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase()
}

function isShellAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)
}

function takeEnvSplitStringOperand(token: string, remaining: string[]): string | null {
  if (token === '-S' || token === '--split-string') {
    return remaining.splice(0, 2)[1] ?? ''
  }
  if (token.startsWith('--split-string=')) {
    remaining.shift()
    return token.slice('--split-string='.length)
  }
  if (token.startsWith('-S') && token.length > 2) {
    remaining.shift()
    return token.slice(2)
  }
  return null
}

export function stripShellLaunchPrefix(tokens: string[]): string[] {
  const remaining = [...tokens]
  while (remaining[0] && isShellAssignment(remaining[0])) {
    remaining.shift()
  }
  if (remaining[0] && commandBasename(remaining[0]) === 'env') {
    remaining.shift()
    let optionsEnded = false
    while (remaining[0]) {
      const token = remaining[0]
      if (isShellAssignment(token)) {
        remaining.shift()
        continue
      }
      if (optionsEnded) {
        break
      }
      if (token === '--') {
        remaining.shift()
        optionsEnded = true
        continue
      }
      const splitOperand = takeEnvSplitStringOperand(token, remaining)
      if (splitOperand !== null) {
        remaining.unshift(...tokenizeLeadingShellWords(splitOperand, 32))
        continue
      }
      if (ENV_FLAGS_WITH_VALUES.has(token)) {
        remaining.splice(0, 2)
        continue
      }
      if (token.startsWith('-')) {
        remaining.shift()
        continue
      }
      break
    }
  }
  return remaining
}
