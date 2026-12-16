import type * as Monaco from 'monaco-editor'

export type JsonSchemaCatalog = { schemas: { url: string; fileMatch: string[] }[] }

export function parseJsonSchemaCatalog(text: string): JsonSchemaCatalog {
  const parsed: unknown = JSON.parse(text)
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('schemas' in parsed) ||
    !Array.isArray(parsed.schemas)
  ) {
    throw new Error('Invalid JSON schema catalog')
  }
  const schemas: JsonSchemaCatalog['schemas'] = []
  for (const entry of parsed.schemas) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.url !== 'string' ||
      !/^https?:\/\//i.test(entry.url)
    ) {
      continue
    }
    if (
      !Array.isArray(entry.fileMatch) ||
      !entry.fileMatch.every((name: unknown) => typeof name === 'string')
    ) {
      continue
    }
    schemas.push({ url: entry.url, fileMatch: entry.fileMatch })
  }
  return { schemas }
}

function matchWildcardSegment(value: string, pattern: string): boolean {
  if (!pattern.includes('*')) {
    return value === pattern
  }
  const parts = pattern.split('*')
  const first = parts[0] ?? ''
  const last = parts.at(-1) ?? ''
  if (!value.startsWith(first) || !value.endsWith(last)) {
    return false
  }
  let cursor = first.length
  const limit = value.length - last.length
  if (cursor > limit) {
    return false
  }
  for (let i = 1; i < parts.length - 1; i += 1) {
    const part = parts[i]
    const idx = value.indexOf(part, cursor)
    if (idx === -1 || idx + part.length > limit) {
      return false
    }
    cursor = idx + part.length
  }
  return true
}

function normalizeCatalogPattern(raw: string): string | null {
  let cleaned = raw.trim().replace(/\\/g, '/')
  if (!cleaned || /[?[\]{}]/.test(cleaned)) {
    return null
  }
  while (cleaned.startsWith('**/') || cleaned.startsWith('./') || cleaned.startsWith('/')) {
    if (cleaned.startsWith('**/')) {
      cleaned = cleaned.slice(3)
    } else if (cleaned.startsWith('./')) {
      cleaned = cleaned.slice(2)
    } else {
      cleaned = cleaned.slice(1)
    }
  }
  if (!cleaned || cleaned.includes('**')) {
    return null
  }
  return cleaned.toLowerCase()
}

/** Returns specificity score if positive pattern matches `uriPath`, or `null`. */
function matchPositivePattern(uriPath: string, positivePattern: string): number | null {
  const cleaned = normalizeCatalogPattern(positivePattern)
  if (!cleaned) {
    return null
  }
  const pathSegments = uriPath.replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean)
  if (pathSegments.length === 0) {
    return null
  }
  const patternSegments = cleaned.split('/').filter(Boolean)
  if (patternSegments.length === 0 || patternSegments.length > pathSegments.length) {
    return null
  }
  const start = pathSegments.length - patternSegments.length
  for (let i = 0; i < patternSegments.length; i += 1) {
    if (!matchWildcardSegment(pathSegments[start + i], patternSegments[i])) {
      return null
    }
  }
  const hasPath = patternSegments.length > 1
  const hasWildcard = cleaned.includes('*')
  const tier = hasPath ? (hasWildcard ? 2 : 4) : hasWildcard ? 1 : 3
  const literalChars = cleaned.replace(/\*/g, '').length
  return tier * 10_000 + literalChars
}

/** True for a pattern that is only a file name, such as `manifest.json`, so it matches in any folder. */
function isBareFileNamePattern(pattern: string): boolean {
  const cleaned = normalizeCatalogPattern(pattern)
  return cleaned !== null && !/[/*]/.test(cleaned)
}

// Zero-regex matcher for common SchemaStore fileMatch patterns (exact names, recursive prefixes, path suffixes, and `*` segment globs).
export function matchesSchemaStorePattern(uriPath: string, rawPattern: string): boolean {
  const trimmed = rawPattern.trim()
  if (!trimmed || trimmed.startsWith('!')) {
    return false
  }
  return matchPositivePattern(uriPath, trimmed) !== null
}

/**
 * Selects the highest-specificity SchemaStore URL for `uriPath`, honoring `!` exclusions, or none
 * when several schemas claim the file's name.
 */
export function matchCatalogSchemaUrl(catalog: JsonSchemaCatalog, uriPath: string): string | null {
  let bestUrl: string | null = null
  let bestScore = -1
  const nameClaims = new Set<string>()
  for (const schema of catalog.schemas) {
    let excluded = false
    let schemaBest = -1
    let claimsName = false
    for (const raw of schema.fileMatch) {
      const trimmed = raw.trim()
      if (!trimmed) {
        continue
      }
      if (trimmed.startsWith('!')) {
        if (matchPositivePattern(uriPath, trimmed.slice(1)) !== null) {
          excluded = true
          break
        }
        continue
      }
      const score = matchPositivePattern(uriPath, trimmed)
      if (score !== null && score > schemaBest) {
        schemaBest = score
      }
      if (score !== null && isBareFileNamePattern(trimmed)) {
        claimsName = true
      }
    }
    if (!excluded && claimsName) {
      nameClaims.add(schema.url)
    }
    if (!excluded && schemaBest > bestScore) {
      bestScore = schemaBest
      bestUrl = schema.url
    }
  }
  // Why: unrelated formats share some names (manifest.json: browser extension, web app, Foxx,
  // Home Assistant, SAP UI5). Any pick shows another format's errors, so only `$schema` applies.
  return nameClaims.size > 1 ? null : bestUrl
}

/** Formats a model URI for vscode-json-languageservice's unencoded glob matcher using `\xNN` escapes that bypass `glob.js`'s special characters. */
export function toJsonSchemaFileMatch(uri: Pick<Monaco.Uri, 'with'>): string {
  const unencoded = uri.with({ query: '', fragment: '' }).toString(true)
  return unencoded.replace(
    /[\\[\]{}?*]/g,
    (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`
  )
}
