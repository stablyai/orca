/** `@(…)` matches once; the other kinds are also RegExp quantifiers. */
function closeExtglob(kind: string | undefined): string {
  return kind === '+' || kind === '*' || kind === '?' ? `)${kind}` : ')'
}

/** Reads the class whose `[` is at `open`; null when no `]` closes it. */
function readCharacterClass(pattern: string, open: number): { source: string; end: number } | null {
  let index = open + 1
  let source = '['
  if (index < pattern.length && (pattern[index] === '!' || pattern[index] === '^')) {
    source += '^'
    index += 1
  }
  // A `]` right after the opening is a member.
  for (let hasMember = false; index < pattern.length; index += 1, hasMember = true) {
    if (pattern[index] === ']' && hasMember) {
      return { source: `${source}]`, end: index + 1 }
    }
    source += pattern[index] === ']' ? '\\]' : pattern[index]
  }
  return null
}

/**
 * Converts a Parcel-style glob (including extglobs like `** /*.@(log|bak)`) into an anchored RegExp
 * matching normalized relative paths, matching `native/orca-sidecar/src/filter.rs`.
 */
export function globIgnoreToRegExp(pattern: string, caseInsensitive = false): RegExp {
  const normalized = process.platform === 'win32' ? pattern.replace(/\\/g, '/') : pattern
  let out = '^'
  let braceDepth = 0
  let literalParenDepth = 0
  const extglobStack: string[] = []
  let i = 0
  while (i < normalized.length) {
    const ch = normalized[i]
    if ((ch === '@' || ch === '+' || ch === '*' || ch === '?') && normalized[i + 1] === '(') {
      extglobStack.push(ch)
      i += 2
      out += '(?:'
      continue
    }
    if (ch === '(') {
      if (extglobStack.length > 0) {
        literalParenDepth += 1
      }
      out += '\\('
      i += 1
    } else if (ch === ')' && literalParenDepth > 0) {
      literalParenDepth -= 1
      out += '\\)'
      i += 1
    } else if (ch === ')' && extglobStack.length > 0) {
      out += closeExtglob(extglobStack.pop())
      i += 1
    } else if (ch === '|' && extglobStack.length > 0 && literalParenDepth === 0) {
      i += 1
      out += '|'
    } else if (ch === '*') {
      if (normalized[i + 1] === '*') {
        i += 2
        if (normalized[i] === '/') {
          i += 1
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        i += 1
        out += '[^/]*'
      }
    } else if (ch === '?') {
      i += 1
      out += '[^/]'
    } else if (ch === '{') {
      braceDepth += 1
      i += 1
      out += '(?:'
    } else if (ch === '}' && braceDepth > 0) {
      braceDepth -= 1
      i += 1
      out += ')'
    } else if (ch === ',' && braceDepth > 0) {
      i += 1
      out += '|'
    } else if (ch === '[') {
      const characterClass = readCharacterClass(normalized, i)
      out += characterClass?.source ?? '\\['
      i = characterClass?.end ?? i + 1
    } else {
      out += '.+^$()|\\[]{}'.includes(ch) ? `\\${ch}` : ch
      i += 1
    }
  }
  while (extglobStack.length > 0) {
    out += closeExtglob(extglobStack.pop())
  }
  while (braceDepth > 0) {
    out += ')'
    braceDepth -= 1
  }
  return new RegExp(`${out}(?:/.*)?$`, caseInsensitive ? 'i' : '')
}

export function isGlobIgnoreEntry(entry: string): boolean {
  return /[*?[\]{}]|[@+]\(/.test(entry)
}
