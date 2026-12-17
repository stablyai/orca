import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { JSONSchemaService } from 'monaco-editor/esm/external/vscode-json-languageservice/lib/esm/services/jsonSchemaService.js'

// Monaco resolves a reference without `://` against the referring schema, so the marker needs an authority to stay absolute.
const BLOCKED_SCHEMA_PREFIX = 'orca-blocked-schema://'
const BLOCKED_SCHEMA_ERRORS = new Map<string, string>([
  ['cross-host', 'A JSON schema must be on the same host as the file that uses it'],
  [
    'literal',
    'A JSON schema reference cannot point into an enum, const, default, or examples value'
  ],
  ['container', 'A JSON schema reference must point to a schema, not to a map of named schemas'],
  ['prototype', 'A JSON schema reference cannot traverse prototype properties']
])

// Values under these keywords are JSON data literals, not subschemas.
const LITERAL_KEYWORDS = new Set(['const', 'default', 'enum', 'examples'])
const PROTOTYPE_POINTER_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

// Entries under these keywords are named subschemas, so a key itself can be a schema keyword name.
const NAMED_SCHEMA_KEYWORDS = new Set([
  '$defs',
  'definitions',
  'dependencies',
  'dependentSchemas',
  'patternProperties',
  'properties'
])

let installed = false

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Severs any `__proto__`-injected prototype chain produced by jsonc-parser before traversing own properties. */
function neutralizeInjectedPrototype(value: object): void {
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    Object.setPrototypeOf(value, Object.prototype)
  }
}

/**
 * Returns `null` ONLY for remote HTTP(S) schemas; local/remote-host URIs return their host key,
 * and unknown schemes fail closed with a distinct sentinel.
 */
function hostOf(uri: string): string | null {
  const parsed = URI.parse(uri)
  const scheme = parsed.scheme.toLowerCase()
  if (scheme === 'http' || scheme === 'https') {
    return null
  }
  if (scheme === 'file') {
    return 'file'
  }
  if (scheme === 'vscode-remote') {
    // UNC paths on one remote host only differ by the authority suffix.
    return `vscode-remote:${parsed.authority.toLowerCase().replace(/-unc$/, '')}`
  }
  return `unsupported:${scheme}`
}

export function blockedSchemaError(uri: string): string | undefined {
  if (!uri.startsWith(BLOCKED_SCHEMA_PREFIX)) {
    return undefined
  }
  const reason = uri.slice(BLOCKED_SCHEMA_PREFIX.length).split('/', 1)[0]
  return BLOCKED_SCHEMA_ERRORS.get(reason) ?? BLOCKED_SCHEMA_ERRORS.get('cross-host')
}

function sameHostSchemaId(target: string, referrer: string): string {
  const host = hostOf(target)
  return host === null || host === hostOf(referrer)
    ? target
    : `${BLOCKED_SCHEMA_PREFIX}cross-host/${target}`
}

type BlockedPointer = 'literal' | 'container' | 'prototype'

/**
 * Mirrors Monaco's JSON pointer walk so a `$ref` fragment cannot elevate a literal value,
 * a prototype property, or a named-schema container map (`properties`, `$defs`, etc.) into a subschema.
 */
function blockedPointer(fragment: string): BlockedPointer | undefined {
  if (!fragment.startsWith('/')) {
    return undefined
  }
  let path: string
  try {
    path = decodeURIComponent(fragment)
  } catch {
    return undefined
  }
  let named = false
  for (const segment of path.slice(1).split('/')) {
    const key = segment.replace(/~1/g, '/').replace(/~0/g, '~')
    if (PROTOTYPE_POINTER_KEYS.has(key)) {
      return 'prototype'
    }
    if (!named && LITERAL_KEYWORDS.has(key)) {
      return 'literal'
    }
    named = !named && NAMED_SCHEMA_KEYWORDS.has(key)
  }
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

/** Rewrites `$ref` inside subschemas only; literal keyword values stay untouched for exact validation. */
function restrictRefs(schema: unknown, schemaUri: string): void {
  const pending: unknown[] = [schema]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node || typeof node !== 'object') {
      continue
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        pending.push(node[i])
      }
      continue
    }
    if (!isPlainRecord(node)) {
      continue
    }
    neutralizeInjectedPrototype(node)
    if (typeof node.$ref === 'string') {
      node.$ref = restrictRef(node.$ref, schemaUri)
    }
    for (const [key, value] of Object.entries(node)) {
      if (NAMED_SCHEMA_KEYWORDS.has(key) && isPlainRecord(value)) {
        neutralizeInjectedPrototype(value)
        for (const child of Object.values(value)) {
          pending.push(child)
        }
      } else if (!LITERAL_KEYWORDS.has(key)) {
        pending.push(value)
      }
    }
  }
}

/** Binds `$schema` and `$ref` lookups to the referring file/schema host before the worker fetches by URL. */
export function restrictJsonSchemaHosts(
  fallback?: JSONSchemaService['getSchemaFromProperty']
): void {
  if (installed) {
    return
  }
  installed = true
  const service = JSONSchemaService.prototype
  const fromProperty = service.getSchemaFromProperty
  service.getSchemaFromProperty = function (resource, document) {
    const id = fromProperty.call(this, resource, document) ?? fallback?.(resource, document)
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
