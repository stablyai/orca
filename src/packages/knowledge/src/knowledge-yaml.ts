import { parseDocument, stringify } from 'yaml'

export function parseKnowledgeYaml(raw: string): unknown {
  const document = parseDocument(raw, { uniqueKeys: true, schema: 'core' })
  if (document.errors.length || document.warnings.length) {
    throw new Error(
      `Invalid YAML: ${[...document.errors, ...document.warnings]
        .map((issue) => issue.message)
        .join('; ')}`
    )
  }
  const value: unknown = document.toJS({ maxAliasCount: 0 })
  assertKnowledgeJson(value)
  return value
}

export function assertKnowledgeJson(value: unknown, depth = 0): void {
  if (depth > 20) {
    throw new Error('Metadata nesting exceeds 20 levels')
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item) => assertKnowledgeJson(item, depth + 1))
    return
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    Object.values(value).forEach((item) => assertKnowledgeJson(item, depth + 1))
    return
  }
  throw new Error('Metadata must contain finite JSON-compatible values')
}

export function serializeKnowledgeYaml(value: unknown): string {
  assertKnowledgeJson(value)
  return stringify(value, { schema: 'core', lineWidth: 0, aliasDuplicateObjects: false })
}
