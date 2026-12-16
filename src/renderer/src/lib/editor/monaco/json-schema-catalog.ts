import type * as Monaco from 'monaco-editor'

export type JsonSchemaCatalog = { schemas: { url: string; fileMatch: string[]; name?: string }[] }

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
    schemas.push({
      url: entry.url,
      fileMatch: entry.fileMatch,
      ...(typeof entry.name === 'string' ? { name: entry.name } : {})
    })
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

// Zero-regex matcher for common SchemaStore fileMatch patterns (exact names, recursive prefixes, path suffixes, and `*` segment globs).
export function matchesSchemaStorePattern(uriPath: string, rawPattern: string): boolean {
  const trimmed = rawPattern.trim()
  if (!trimmed || trimmed.startsWith('!')) {
    return false
  }
  return matchPositivePattern(uriPath, trimmed) !== null
}

/** Prefer a manifest format only among catalog entries that actually match this path. */
export function manifestSchemaName(text: string, previous?: string): string | undefined {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    // Keep the current schema while an edit leaves the JSON incomplete.
    return previous
  }
  if (!doc || typeof doc !== 'object' || 'sap.app' in doc || 'sap.ui' in doc || 'engines' in doc) {
    return undefined
  }
  if ('manifest_version' in doc && typeof doc.manifest_version === 'number') {
    return 'WebExtensions'
  }
  if ('domain' in doc && typeof doc.domain === 'string') {
    return 'Home Assistant Integration Manifest'
  }
  if (
    'start_url' in doc &&
    typeof doc.start_url === 'string' &&
    ('short_name' in doc || 'display' in doc)
  ) {
    return 'Web App Manifest'
  }
  return undefined
}

/** Selects the highest-specificity SchemaStore URL for `uriPath`, honoring `!` exclusions. */
export function matchCatalogSchemaUrl(
  catalog: JsonSchemaCatalog,
  uriPath: string,
  preferredName?: string
): string | null {
  // The core Home Assistant schema forbids custom versions and requires home-assistant.io docs.
  if (
    preferredName === 'Home Assistant Integration Manifest' &&
    matchesSchemaStorePattern(uriPath, 'custom_components/*/manifest.json')
  ) {
    return null
  }
  let bestUrl: string | null = null
  let bestScore = -1
  for (const schema of catalog.schemas) {
    let excluded = false
    let schemaBest = -1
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
    }
    if (!excluded && schemaBest >= 0 && preferredName && schema.name === preferredName) {
      return schema.url
    }
    if (!excluded && schemaBest > bestScore) {
      bestScore = schemaBest
      bestUrl = schema.url
    }
  }
  return bestUrl
}

/** Formats a model URI for vscode-json-languageservice's unencoded glob matcher using `\xNN` escapes that bypass `glob.js`'s special characters. */
export function toJsonSchemaFileMatch(uri: Pick<Monaco.Uri, 'with'>): string {
  const unencoded = uri.with({ query: '', fragment: '' }).toString(true)
  return unencoded.replace(
    /[\\[\]{}?*]/g,
    (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`
  )
}
