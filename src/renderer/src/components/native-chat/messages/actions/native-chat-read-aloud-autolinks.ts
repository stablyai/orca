/** Keeps autolink text and drops reference-style link definitions from Read Aloud speech text. */

/** Linear check for `<scheme:rest>` autolink contents (no whitespace or angle brackets inside). */
function isUrlAutolink(candidate: string): boolean {
  const first = candidate[0]
  if (first === undefined || !/[A-Za-z]/.test(first)) {
    return false
  }
  let index = 1
  while (index < candidate.length) {
    const char = candidate[index]
    if (char === ':') {
      return index > 0 && index < candidate.length - 1
    }
    if (!/[A-Za-z0-9+.-]/.test(char)) {
      return false
    }
    index += 1
  }
  return false
}

/** Linear check for `<local@domain.tld>` autolink contents. */
function isEmailAutolink(candidate: string): boolean {
  const at = candidate.indexOf('@')
  if (at <= 0 || candidate.includes('@', at + 1)) {
    return false
  }
  const domain = candidate.slice(at + 1)
  const dot = domain.indexOf('.')
  return dot > 0 && dot < domain.length - 1
}

/**
 * Unwrap autolinks (`<https://example.com>`, `<dev@example.com>`) to their visible label so the
 * HTML-tag cleanup does not drop them. Scans complete `<...>` candidates linearly; anything that is
 * not an autolink (tags, comparisons) is left for the tag pass.
 */
export function unwrapAutolinks(text: string): string {
  if (!text.includes('<')) {
    return text
  }
  let result = ''
  let index = 0
  while (index < text.length) {
    const open = text.indexOf('<', index)
    if (open === -1) {
      return result + text.slice(index)
    }
    result += text.slice(index, open)
    let end = open + 1
    while (end < text.length) {
      const char = text[end]
      if (
        char === '>' ||
        char === '<' ||
        char === ' ' ||
        char === '\t' ||
        char === '\n' ||
        char === '\r'
      ) {
        break
      }
      end += 1
    }
    if (text[end] === '>') {
      const candidate = text.slice(open + 1, end)
      if (isUrlAutolink(candidate) || isEmailAutolink(candidate)) {
        result += candidate
        index = end + 1
        continue
      }
    }
    result += '<'
    index = open + 1
  }
  return result
}

/** Blank out the validated reference-definition line ranges, keeping the line structure. */
export function stripLinkDefinitions(text: string, lines: readonly [number, number][]): string {
  if (lines.length === 0) {
    return text
  }
  let result = ''
  let cursor = 0
  for (const [start, end] of lines) {
    result += `${text.slice(cursor, start)} `
    cursor = end
  }
  return result + text.slice(cursor)
}
