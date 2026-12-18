function hasBalancedParens(value: string): boolean {
  let depth = 0
  for (const char of value) {
    if (char === '(') {
      depth += 1
    } else if (char === ')' && --depth < 0) {
      return false
    }
  }
  return depth === 0
}

// Why: a bare CommonMark destination ends at whitespace, a control character or an unmatched ")", so those hrefs need the <...> form.
// A backslash only escapes before punctuation, a symbol or the end, so only those are doubled; "C:\docs" stays as is.
export function formatMarkdownDestination(href: string): string {
  const safe = href
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/\\(?=[\p{P}\p{S}]|$)/gu, '\\\\')
  const needsAngles = safe === '' || /[\s\p{Cc}<>]/u.test(safe) || !hasBalancedParens(safe)
  return needsAngles ? `<${safe.replace(/[<>]/g, '\\$&')}>` : safe
}

export function formatMarkdownLink(
  label: string,
  link: { href?: string | null; title?: string | null }
): string {
  const title = link.title ? ` "${link.title.replace(/["\\]/g, '\\$&')}"` : ''
  return `[${label}](${formatMarkdownDestination(link.href ?? '')}${title})`
}
