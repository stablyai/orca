import { encodeBase64Bytes } from '@/lib/base64-bytes'

const KATEX_FONT_FAMILY_RE = /^['"]?KaTeX_/i
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)(?:\s*format\(\s*['"]?([^'")]+)['"]?\s*\))?/gi
const MAX_CACHED_FONTS = 32

const inlinedFontCache = new Map<string, string>()

function resolveFontUrl(rawUrl: string, baseUrl: string): string | null {
  try {
    return new URL(rawUrl, baseUrl).href
  } catch {
    return null
  }
}

function fontMimeType(url: string): string {
  if (/\.woff2(?:[?#]|$)/i.test(url)) {
    return 'font/woff2'
  }
  if (/\.woff(?:[?#]|$)/i.test(url)) {
    return 'font/woff'
  }
  if (/\.ttf(?:[?#]|$)/i.test(url)) {
    return 'font/ttf'
  }
  return 'application/octet-stream'
}

async function inlineFontUrl(url: string): Promise<string | null> {
  if (url.startsWith('data:')) {
    return url
  }
  const cached = inlinedFontCache.get(url)
  if (cached) {
    return cached
  }
  try {
    const response = await fetch(url)
    if (!response.ok) {
      return url.startsWith('https:') ? url : null
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    const dataUri = `data:${fontMimeType(url)};base64,${encodeBase64Bytes(bytes)}`
    if (inlinedFontCache.size < MAX_CACHED_FONTS) {
      inlinedFontCache.set(url, dataUri)
    }
    return dataUri
  } catch {
    // Export CSP blocks local file: fonts, so only https: fallbacks survive a failed fetch.
    return url.startsWith('https:') ? url : null
  }
}

async function rewriteFontFaceRule(cssText: string, baseUrl: string): Promise<string> {
  const matches = Array.from(cssText.matchAll(CSS_URL_RE))
  if (matches.length === 0) {
    return cssText
  }
  const hasWoff2 = matches.some((match) => /\.woff2(?:[?#]|$)/i.test(match[2] ?? ''))
  const sources: string[] = []
  for (const match of matches) {
    const rawUrl = match[2] ?? ''
    const isWoff2 = /\.woff2(?:[?#]|$)/i.test(rawUrl)
    if (hasWoff2 && !isWoff2) {
      continue
    }
    const resolved = resolveFontUrl(rawUrl, baseUrl)
    const finalUrl = resolved ? await inlineFontUrl(resolved) : null
    if (!finalUrl) {
      continue
    }
    const format = isWoff2 ? 'woff2' : (match[3] ?? '')
    sources.push(format ? `url("${finalUrl}") format("${format}")` : `url("${finalUrl}")`)
  }
  if (sources.length === 0) {
    return ''
  }
  return cssText.replace(/src\s*:[^;}]+/i, `src:${sources.join(',')}`)
}

async function collectRulesFromList(rules: ArrayLike<CSSRule>, baseUrl: string): Promise<string[]> {
  const collected: string[] = []
  for (const rule of Array.from(rules)) {
    if ('selectorText' in rule && typeof rule.selectorText === 'string') {
      if (rule.selectorText.includes('.katex')) {
        collected.push(rule.cssText)
      }
      continue
    }
    if ('style' in rule && rule.cssText.startsWith('@font-face')) {
      const style = (rule as CSSFontFaceRule).style
      const family = style?.getPropertyValue('font-family').trim() ?? ''
      if (KATEX_FONT_FAMILY_RE.test(family)) {
        const rewritten = await rewriteFontFaceRule(rule.cssText, baseUrl)
        if (rewritten) {
          collected.push(rewritten)
        }
      }
      continue
    }
    if ('cssRules' in rule && 'conditionText' in rule) {
      const nested = await collectRulesFromList((rule as CSSConditionRule).cssRules, baseUrl)
      if (nested.length > 0) {
        const prelude = rule.cssText.slice(0, rule.cssText.indexOf('{')).trim()
        collected.push(`${prelude}{${nested.join('\n')}}`)
      }
    }
  }
  return collected
}

/** Collect loaded KaTeX rules with `.woff2` fonts inlined as `data:` URIs for standalone PDF export. */
export async function collectKatexExportCss(doc: Document): Promise<string> {
  const chunks: string[] = []
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    const baseUrl = sheet.href || doc.baseURI
    const matched = await collectRulesFromList(rules, baseUrl)
    if (matched.length > 0) {
      chunks.push(...matched)
    }
  }
  return chunks.join('\n')
}
