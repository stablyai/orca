export type AdfRecord = Record<string, unknown>

function isAdfRecord(value: unknown): value is AdfRecord {
  return value !== null && typeof value === 'object'
}

export function adfRecord(value: unknown): AdfRecord {
  return isAdfRecord(value) ? value : {}
}

export function adfChildren(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function adfString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function adfPositiveInteger(value: unknown, fallback = 1): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

const ADF_INLINE_NODE_TYPES = new Set([
  'text',
  'hardBreak',
  'mention',
  'emoji',
  'date',
  'status',
  'inlineCard',
  'mediaInline',
  'placeholder',
  'inlineExtension'
])

export function isAdfInlineNode(value: unknown): boolean {
  return ADF_INLINE_NODE_TYPES.has(adfString(adfRecord(value).type))
}
