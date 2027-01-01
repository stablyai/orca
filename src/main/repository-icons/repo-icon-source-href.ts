const LINK_START_RE = /<link\b/gi
const LINK_ICON_HTML_RE =
  /<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["']([^"'?]+))[^>]*>/iy
const LINK_ICON_OBJECT_RE =
  /(?=[^}]*\brel\s*:\s*["'](?:icon|shortcut icon)["'])(?=[^}]*\bhref\s*:\s*["']([^"'?]+))[^}]*/iy
const LINK_OBJECT_PROP_RE = /\b(?:rel|href)\s*:/i
const MAX_EXTRACTED_ICON_HREFS = 16

type IndexedHref = { index: number; href: string }

function collectHtmlIconHrefs(source: string): IndexedHref[] {
  const matches: IndexedHref[] = []
  const seen = new Set<string>()
  LINK_START_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while (seen.size < MAX_EXTRACTED_ICON_HREFS && (match = LINK_START_RE.exec(source))) {
    LINK_ICON_HTML_RE.lastIndex = match.index
    const iconMatch = LINK_ICON_HTML_RE.exec(source)
    if (iconMatch?.[1] !== undefined) {
      if (!seen.has(iconMatch[1])) {
        seen.add(iconMatch[1])
        matches.push({ index: match.index, href: iconMatch[1] })
      }
      LINK_START_RE.lastIndex = LINK_ICON_HTML_RE.lastIndex
      continue
    }
    // Later link starts before the same closing angle see only a subset of these attributes.
    const closingAngle = source.indexOf('>', LINK_START_RE.lastIndex)
    if (closingAngle === -1) {
      return matches
    }
    LINK_START_RE.lastIndex = closingAngle + 1
  }
  return matches
}

function pushOpenBraces(source: string, from: number, to: number, openBraces: number[]): void {
  // indexOf would rescan the rest of the file for every closing brace.
  for (let i = from; i < to; i++) {
    if (source[i] === '{') {
      openBraces.push(i)
    }
  }
}

function collectObjectIconHrefs(source: string): IndexedHref[] {
  const matches: IndexedHref[] = []
  const seen = new Set<string>()
  const openBraces: number[] = []
  let start = 0
  while (seen.size < MAX_EXTRACTED_ICON_HREFS && start <= source.length) {
    // Every suffix before the next closing brace sees the same candidate properties.
    LINK_ICON_OBJECT_RE.lastIndex = start
    const match = LINK_ICON_OBJECT_RE.exec(source)
    const closingBrace = source.indexOf('}', start)
    const windowEnd = closingBrace === -1 ? source.length : closingBrace
    const href = match?.[1]
    if (match && href !== undefined && !seen.has(href)) {
      seen.add(href)
      const propMatch = LINK_OBJECT_PROP_RE.exec(match[0])
      const propIndex = propMatch ? start + propMatch.index : windowEnd
      pushOpenBraces(source, start, propIndex, openBraces)
      matches.push({
        index: openBraces.at(-1) ?? start,
        href
      })
      pushOpenBraces(source, propIndex, windowEnd, openBraces)
    } else {
      pushOpenBraces(source, start, windowEnd, openBraces)
    }
    if (closingBrace === -1) {
      return matches
    }
    openBraces.pop()
    start = closingBrace + 1
  }
  return matches
}

export function extractIconHrefs(source: string): string[] {
  const combined = [...collectHtmlIconHrefs(source), ...collectObjectIconHrefs(source)].sort(
    (a, b) => a.index - b.index
  )
  const hrefs = new Set<string>()
  for (const { href } of combined) {
    hrefs.add(href)
    if (hrefs.size >= MAX_EXTRACTED_ICON_HREFS) {
      break
    }
  }
  return [...hrefs]
}
