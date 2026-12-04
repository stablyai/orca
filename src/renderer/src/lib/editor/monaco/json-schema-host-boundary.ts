import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { JSONSchemaService } from 'monaco-editor/esm/external/vscode-json-languageservice/lib/esm/services/jsonSchemaService.js'

const CROSS_HOST_SCHEME = 'orca-cross-host-schema'
export const CROSS_HOST_SCHEMA_ERROR =
  'A JSON schema must be on the same host as the file that uses it'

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

export function isCrossHostSchemaUri(uri: string): boolean {
  return uri.startsWith(`${CROSS_HOST_SCHEME}:`)
}

function sameHostSchemaId(target: string, referrer: string): string {
  const host = hostOf(target)
  return host === null || host === hostOf(referrer) ? target : `${CROSS_HOST_SCHEME}:${target}`
}

function restrictRefs(schema: unknown, schemaUri: string): void {
  const pending = [schema]
  while (pending.length) {
    const node = pending.pop()
    if (!node || typeof node !== 'object') {
      continue
    }
    const record = node as Record<string, unknown>
    if (typeof record.$ref === 'string') {
      const [target, ...fragment] = record.$ref.split('#')
      if (/^[a-z][\w+.-]*:/i.test(target)) {
        record.$ref = [sameHostSchemaId(target, schemaUri), ...fragment].join('#')
      }
    }
    for (const value of Object.values(record)) {
      pending.push(value)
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
