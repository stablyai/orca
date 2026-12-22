export type CodexRolloutPathResult = { path: string | null }

export function parseCodexRolloutPathResult(value: unknown): CodexRolloutPathResult | null {
  return value !== null &&
    typeof value === 'object' &&
    'path' in value &&
    (value.path === null || typeof value.path === 'string')
    ? { path: value.path }
    : null
}
