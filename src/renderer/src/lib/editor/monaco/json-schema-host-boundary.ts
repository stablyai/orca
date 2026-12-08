import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { JSONSchemaService } from 'monaco-editor/esm/external/vscode-json-languageservice/lib/esm/services/jsonSchemaService.js'

// Monaco resolves a reference without `://` against the referring schema, so the marker needs an authority to stay absolute.
const BLOCKED_SCHEMA_PREFIX = 'orca-blocked-schema://'
const BLOCKED_SCHEMA_ERRORS: Record<string, string> = {
  'cross-host': 'A JSON schema must be on the same host as the file that uses it',
  literal: 'A JSON schema reference cannot point into an enum, const, default, or examples value',
  container: 'A JSON schema reference must point to a schema, not to a map of named schemas'
}
// The values of these keywords are data, not subschemas.
const LITERAL_KEYWORDS = new Set(['const', 'default', 'enum', 'examples'])
// The members of these keywords are named subschemas, so a member can have a keyword name.
const NAMED_SCHEMA_KEYWORDS = new Set([
  '$defs',
  'definitions',
  'dependencies',
  'dependentSchemas',
  'patternProperties',
  'properties'
])

function hostOf(uri: string): string | null {
  const parsed = URI.parse(uri)
  if (parsed.scheme === 'file') {
    return 'file'
  }
  // UNC paths on one remote host only differ by the authority suffix.
  return parsed.scheme === 'vscode-remote'
    ? `vscode-remote:${parsed.authority.replace(/-unc$/, '')}`
    : null
}

export function blockedSchemaError(uri: string): string | undefined {
  if (!uri.startsWith(BLOCKED_SCHEMA_PREFIX)) {
    return undefined
  }
  const reason = uri.slice(BLOCKED_SCHEMA_PREFIX.length).split('/', 1)[0]
  return BLOCKED_SCHEMA_ERRORS[reason] ?? BLOCKED_SCHEMA_ERRORS['cross-host']
}

function sameHostSchemaId(target: string, referrer: string): string {
  const host = hostOf(target)
  return host === null || host === hostOf(referrer)
    ? target
    : `${BLOCKED_SCHEMA_PREFIX}cross-host/${target}`
}

type BlockedPointer = 'literal' | 'container'

/**
 * Follows a JSON pointer the way Monaco does. restrictRefs checks only the subschemas of a schema, so a pointer
 * must not turn anything else into a schema: a literal value, or a map of named schemas such as `properties`,
 * whose members would become keywords (its `$ref` member, or a literal under a member named `default`).
 */
function blockedPointer(fragment: string): BlockedPointer | undefined {
  if (!fragment.startsWith('/')) {
    return undefined
  }
  let path: string
  try {
    path = decodeURIComponent(fragment)
  } catch {
    // Monaco fails on the same pointer, so the pointer does not reach anything.
    return undefined
  }
  let named = false
  for (const segment of path.slice(1).split('/')) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!named && LITERAL_KEYWORDS.has(key)) {
      return 'literal'
    }
    named = !named && NAMED_SCHEMA_KEYWORDS.has(key)
  }
  // `named` is still set when the last segment is a map keyword, so the pointer ends on the map itself.
  return named ? 'container' : undefined
}

function restrictRef(ref: string, schemaUri: string): string {
  const hash = ref.indexOf('#')
  const target = hash === -1 ? ref : ref.slice(0, hash)
  const suffix = hash === -1 ? '' : ref.slice(hash)
  const blocked = blockedPointer(suffix.slice(1).split('#', 1)[0])
  if (blocked) {
    return `${BLOCKED_SCHEMA_PREFIX}${blocked}/${target || schemaUri}${suffix}`
  }
  return /^[a-z][\w+.-]*:/i.test(target) ? sameHostSchemaId(target, schemaUri) + suffix : ref
}

/** Rewrites `$ref` in subschemas only. Literal values keep their exact content, because validation compares against them. */
function restrictRefs(schema: unknown, schemaUri: string): void {
  const pending = [schema]
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object') {
      continue
    }
    if (Array.isArray(node)) {
      pending.push(...node)
      continue
    }
    const record = node as Record<string, unknown>
    if (typeof record.$ref === 'string') {
      record.$ref = restrictRef(record.$ref, schemaUri)
    }
    for (const [key, value] of Object.entries(record)) {
      if (NAMED_SCHEMA_KEYWORDS.has(key) && value && typeof value === 'object') {
        pending.push(...Object.values(value))
      } else if (!LITERAL_KEYWORDS.has(key)) {
        pending.push(value)
      }
    }
  }
}

/** Monaco requests schemas by URL only, so bind each reference to the host of the file or schema that made it while the worker still knows it. */
export function restrictJsonSchemaHosts(): void {
  const service = JSONSchemaService.prototype
  const fromProperty = service.getSchemaFromProperty
  service.getSchemaFromProperty = function (resource, document) {
    const id = fromProperty.call(this, resource, document)
    return id === undefined ? id : sameHostSchemaId(id, resource)
  }
  const load = service.loadSchema
  service.loadSchema = function (url) {
    return load.call(this, url).then((unresolved) => {
      restrictRefs(unresolved.schema, url)
      return unresolved
    })
  }
}
