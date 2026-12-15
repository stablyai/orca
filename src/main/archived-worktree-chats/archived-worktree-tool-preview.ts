const MAX_PREVIEW_TOOL_CHARS = 320

export function truncateToolPreview(value: string, maxChars = MAX_PREVIEW_TOOL_CHARS): string {
  const trimmed = value.trim()
  if (trimmed.length <= maxChars) {
    return trimmed
  }
  return `${trimmed.slice(0, maxChars)}…`
}

export function formatToolInputPreview(input: unknown): string | undefined {
  if (input === null || input === undefined) {
    return undefined
  }
  if (typeof input === 'string') {
    const trimmed = input.trim()
    return trimmed ? truncateToolPreview(trimmed) : undefined
  }
  try {
    const serialized = JSON.stringify(input)
    return serialized && serialized !== '{}' ? truncateToolPreview(serialized) : undefined
  } catch {
    return undefined
  }
}
