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
      const kind = extglobStack.pop()
      i += 1
      out += ')'
      if (kind === '+' || kind === '*' || kind === '?') {
        out += kind
      }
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
      let idx = i + 1
      let cls = '['
      if (idx < normalized.length && (normalized[idx] === '!' || normalized[idx] === '^')) {
        cls += '^'
        idx += 1
      }
      let hasMember = false
      let closed = false
      while (idx < normalized.length) {
        if (normalized[idx] === ']' && hasMember) {
          cls += ']'
          idx += 1
          closed = true
          break
        }
        cls +=
          normalized[idx] === ']' || normalized[idx] === '\\'
            ? `\\${normalized[idx]}`
            : normalized[idx]
        hasMember = true
        idx += 1
      }
      if (closed) {
        out += cls
        i = idx
      } else {
        out += '\\['
        i += 1
      }
    } else {
      out += '.+^$()|\\[]{}'.includes(ch) ? `\\${ch}` : ch
      i += 1
    }
  }
  while (extglobStack.length > 0) {
    const kind = extglobStack.pop()
    out += ')'
    if (kind === '+' || kind === '*' || kind === '?') {
      out += kind
    }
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
