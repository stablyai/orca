const referenceFields = new Set([
  'dependencies',
  'entities',
  'owner',
  'source_page',
  'from',
  'to',
  'fields'
])

export function resolveKnowledgeBatchReferences(
  input: Record<string, unknown>,
  ids: ReadonlyMap<string, string>
): Record<string, unknown> {
  const resolve = (key: string) => {
    const id = ids.get(key)
    if (!id) {
      throw new Error(`Unknown Knowledge batch reference: @${key}`)
    }
    return id
  }
  const field = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value.startsWith('@') ? resolve(value.slice(1)) : value
    }
    if (Array.isArray(value)) {
      return value.map(field)
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, field(item)]))
    }
    return value
  }
  return Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      referenceFields.has(key)
        ? field(value)
        : key === 'body' && typeof value === 'string'
          ? value.replace(
              /\[\[@([^|\]\r\n]+)(\|[^\]\r\n]+)?\]\]/g,
              (_match, target: string, label: string | undefined) =>
                `[[${resolve(target)}${label ?? ''}]]`
            )
          : value
    ])
  )
}
