const LINK_START_RE = /<link\b/gi
const LINK_ICON_HTML_RE =
  /<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["']([^"'?]+))[^>]*>/iy
const LINK_ICON_OBJECT_RE =
  /(?=[^}]*\brel\s*:\s*["'](?:icon|shortcut icon)["'])(?=[^}]*\bhref\s*:\s*["']([^"'?]+))[^}]*/iy
const MAX_EXTRACTED_ICON_HREFS = 16

function collectHtmlIconHrefs(source: string, hrefs: Set<string>): void {
  LINK_START_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while (hrefs.size < MAX_EXTRACTED_ICON_HREFS && (match = LINK_START_RE.exec(source))) {
    LINK_ICON_HTML_RE.lastIndex = match.index
    const iconMatch = LINK_ICON_HTML_RE.exec(source)
    if (iconMatch?.[1] !== undefined) {
      hrefs.add(iconMatch[1])
      LINK_START_RE.lastIndex = LINK_ICON_HTML_RE.lastIndex
      continue
    }
    // Later link starts before the same closing angle see only a subset of these attributes.
    const closingAngle = source.indexOf('>', LINK_START_RE.lastIndex)
    if (closingAngle === -1) {
      return
    }
    LINK_START_RE.lastIndex = closingAngle + 1
  }
}

function collectObjectIconHrefs(source: string, hrefs: Set<string>): void {
  let start = 0
  while (hrefs.size < MAX_EXTRACTED_ICON_HREFS && start <= source.length) {
    // Every suffix before the next closing brace sees the same candidate properties.
    LINK_ICON_OBJECT_RE.lastIndex = start
    const href = LINK_ICON_OBJECT_RE.exec(source)?.[1]
    if (href !== undefined) {
      hrefs.add(href)
    }
    const closingBrace = source.indexOf('}', start)
    if (closingBrace === -1) {
      return
    }
    start = closingBrace + 1
  }
}

export function extractIconHrefs(source: string): string[] {
  const hrefs = new Set<string>()
  collectHtmlIconHrefs(source, hrefs)
  collectObjectIconHrefs(source, hrefs)
  return [...hrefs]
}
