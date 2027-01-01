// Service-discovery schema flattening and result sanitizing for WeCom CLI office APIs.
import { isRecord } from '#shared/validation/record'

export type WeComMethodInfo = {
  path: string
  httpMethod: string
  description: string
  inputSchema: Record<string, unknown>
}

export type JsonRecord = Record<string, unknown>

const SERVICE_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/
const METHOD_PATH_RE = /^\/[a-zA-Z0-9/_-]+$/
const MAX_DESCRIPTION_CHARS = 160
const MAX_REF_DEPTH = 8
const MAX_SCHEMA_BYTES = 24_000

export const isValidWeComServiceName = (service: string): boolean => SERVICE_NAME_RE.test(service)

/** Only a leading-slash path over safe URL characters; no query, host or dot segments. */
export function isValidWeComMethodPath(path: string): boolean {
  return (
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !path.includes('//') &&
    !path.split('/').some((seg) => seg === '.' || seg === '..') &&
    METHOD_PATH_RE.test(path)
  )
}

const clipText = (value: unknown, max = MAX_DESCRIPTION_CHARS): string | undefined => {
  if (typeof value !== 'string' || !value.trim()) {
    return undefined
  }
  const clean = value.trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function refName(ref: unknown): string | undefined {
  if (typeof ref !== 'string' || !ref) {
    return undefined
  }
  const segments = ref.split('/').filter(Boolean)
  return segments.at(-1)
}

/** Resolves `$ref` into a compact JSON-schema summary, stopping cycles at depth 8. */
function resolveSchema(
  node: unknown,
  schemas: JsonRecord,
  depth: number,
  seenRefs: ReadonlySet<string>
): Record<string, unknown> {
  if (!isRecord(node) || depth >= MAX_REF_DEPTH) {
    return {}
  }
  const target = refName(node.$ref)
  if (target) {
    if (seenRefs.has(target) || !isRecord(schemas[target])) {
      return { $ref: target }
    }
    const nextSeen = new Set(seenRefs).add(target)
    const resolved = resolveSchema(schemas[target], schemas, depth + 1, nextSeen)
    const ownDescription = clipText(node.description)
    return ownDescription ? { ...resolved, description: ownDescription } : resolved
  }
  const out: Record<string, unknown> = {}
  if (typeof node.type === 'string') {
    out.type = node.type
  }
  const description = clipText(node.description)
  if (description) {
    out.description = description
  }
  if (Array.isArray(node.enum)) {
    out.enum = node.enum.slice(0, 50)
  }
  if (Array.isArray(node.required)) {
    out.required = node.required.filter((key): key is string => typeof key === 'string')
  }
  if (isRecord(node.items)) {
    out.items = resolveSchema(node.items, schemas, depth + 1, seenRefs)
  }
  if (isRecord(node.properties)) {
    const props: Record<string, unknown> = {}
    for (const [key, prop] of Object.entries(node.properties).slice(0, 80)) {
      props[key] = resolveSchema(prop, schemas, depth + 1, seenRefs)
    }
    out.properties = props
  }
  return out
}

function walkResources(node: JsonRecord, schemas: JsonRecord, into: WeComMethodInfo[]): void {
  if (isRecord(node.methods)) {
    for (const method of Object.values(node.methods)) {
      if (!isRecord(method) || typeof method.path !== 'string') {
        continue
      }
      if (!isValidWeComMethodPath(method.path)) {
        continue
      }
      const inputSchema = resolveSchema(method.request ?? {}, schemas, 0, new Set())
      into.push({
        path: method.path,
        httpMethod: typeof method.http_method === 'string' ? method.http_method : 'POST',
        description: clipText(method.description) ?? '',
        inputSchema
      })
    }
  }
  if (isRecord(node.resources)) {
    for (const child of Object.values(node.resources)) {
      if (isRecord(child)) {
        walkResources(child, schemas, into)
      }
    }
  }
}

/** Complete deduplicated inventory of methods WeCom advertised, for call addressing. */
export function listAllServiceMethods(serviceSchema: unknown): WeComMethodInfo[] {
  if (!isRecord(serviceSchema)) {
    return []
  }
  const schemas = isRecord(serviceSchema.schemas) ? serviceSchema.schemas : {}
  const methods: WeComMethodInfo[] = []
  if (isRecord(serviceSchema.methods)) {
    walkResources({ methods: serviceSchema.methods }, schemas, methods)
  }
  if (isRecord(serviceSchema.resources)) {
    walkResources({ resources: serviceSchema.resources }, schemas, methods)
  }
  // De-duplicate by path while keeping discovery order.
  const seen = new Set<string>()
  return methods.filter((method) => {
    if (seen.has(method.path)) {
      return false
    }
    seen.add(method.path)
    return true
  })
}

/** Model-facing method summaries bounded by MAX_SCHEMA_BYTES (may omit trailing methods). */
export function listServiceMethods(serviceSchema: unknown): WeComMethodInfo[] {
  return fitBudget(listAllServiceMethods(serviceSchema))
}

function fitBudget(methods: WeComMethodInfo[]): WeComMethodInfo[] {
  let size = Buffer.byteLength(JSON.stringify(methods), 'utf8')
  if (size <= MAX_SCHEMA_BYTES) {
    return methods
  }
  const compacted = methods.map((method) => ({
    ...method,
    description: method.description.slice(0, 80),
    inputSchema: summarizeProperties(method.inputSchema)
  }))
  if (Buffer.byteLength(JSON.stringify(compacted), 'utf8') <= MAX_SCHEMA_BYTES) {
    return compacted
  }
  // Compact form still exceeds the byte budget: pack as many summaries as fit instead of a fixed count.
  const packed: WeComMethodInfo[] = []
  let usedBytes = 2
  for (const method of compacted) {
    const itemBytes = Buffer.byteLength(JSON.stringify(method), 'utf8') + (packed.length ? 1 : 0)
    if (usedBytes + itemBytes > MAX_SCHEMA_BYTES) {
      break
    }
    packed.push(method)
    usedBytes += itemBytes
  }
  return packed
}

function summarizeProperties(schema: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(schema.properties)) {
    return schema
  }
  const properties: Record<string, unknown> = {}
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!isRecord(prop)) {
      properties[key] = {}
      continue
    }
    const brief: Record<string, unknown> = {}
    if (typeof prop.type === 'string') {
      brief.type = prop.type
    }
    if (typeof prop.description === 'string') {
      brief.description = prop.description.slice(0, 60)
    }
    if (Array.isArray(prop.enum)) {
      brief.enum = prop.enum.slice(0, 20)
    }
    properties[key] = brief
  }
  return {
    ...(schema.type ? { type: schema.type } : {}),
    ...(schema.required ? { required: schema.required } : {}),
    properties
  }
}

/** Parses the slash form of a discovery path into dot notation, e.g. `/calendar/schedules/list` → `calendar.schedules.list`. */
export const methodDotName = (path: string): string => path.replace(/^\/+/, '').replace(/\//g, '.')
