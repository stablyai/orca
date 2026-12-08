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

// Why: a bare CommonMark destination ends at whitespace or an unmatched ")", so those hrefs need the <...> form.
export function formatMarkdownDestination(href: string): string {
  const safe = href.replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  const needsAngles = safe === '' || /[\s<>]/.test(safe) || !hasBalancedParens(safe)
  return needsAngles ? `<${safe.replace(/[<>]/g, '\\$&')}>` : safe
}
