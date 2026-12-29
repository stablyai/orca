import type { MobileSyntaxSegment } from './mobile-file-syntax'

const MAX_CODE_CACHE_ENTRIES = 256
const MAX_CODE_CACHE_CHARS = 1_500_000

type CachedCodeHighlight = {
  readonly segments: readonly MobileSyntaxSegment[]
  readonly highlighted: boolean
  readonly chars: number
}

const codeHighlightCache = new Map<string, CachedCodeHighlight>()
let cachedCodeChars = 0

type CodeHighlightResult = { segments: readonly MobileSyntaxSegment[]; highlighted: boolean }

export function cachedMobileCodeHighlight(
  language: string,
  maxHighlightChars: number,
  maxHighlightSegments: number,
  code: string,
  maxEntryChars: number,
  compute: () => CodeHighlightResult | null
): CodeHighlightResult {
  const key =
    code.length <= maxEntryChars
      ? `${language}\0${maxHighlightChars}\0${maxHighlightSegments}\0${code}`
      : null
  if (key !== null) {
    const hit = codeHighlightCache.get(key)
    if (hit) {
      codeHighlightCache.delete(key)
      codeHighlightCache.set(key, hit)
      return { segments: hit.segments, highlighted: hit.highlighted }
    }
  }
  const result = compute()
  if (!result) {
    return { segments: [{ text: code, kind: 'plain' }], highlighted: false }
  }
  if (key !== null) {
    const chars = code.length
    const existing = codeHighlightCache.get(key)
    if (existing) {
      cachedCodeChars -= existing.chars
      codeHighlightCache.delete(key)
    }
    codeHighlightCache.set(key, { ...result, chars })
    cachedCodeChars += chars
    while (
      codeHighlightCache.size > MAX_CODE_CACHE_ENTRIES ||
      cachedCodeChars > MAX_CODE_CACHE_CHARS
    ) {
      const oldest = codeHighlightCache.entries().next().value
      if (!oldest) {
        break
      }
      codeHighlightCache.delete(oldest[0])
      cachedCodeChars -= oldest[1].chars
    }
  }
  return result
}
