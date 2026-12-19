// Validated child transcript path extraction for the Pi/OMP subagent roster extension.

export function getPiSubagentTranscriptSourceLines(): string[] {
  return [
    'const SUBAGENT_TRANSCRIPT_PATH_MAX_LENGTH = 1024',
    'function normalizeSubagentTranscriptPath(candidate: unknown): string | undefined {',
    "  if (typeof candidate !== 'string') return undefined",
    '  const trimmed = candidate.trim()',
    "  if (!trimmed || trimmed.length > SUBAGENT_TRANSCRIPT_PATH_MAX_LENGTH || trimmed.includes('\\0') || !trimmed.toLowerCase().endsWith('.jsonl')) return undefined",
    "  const isWindows = /^[A-Za-z]:[\\\\/]/.test(trimmed) || trimmed.startsWith('\\\\\\\\')",
    "  if (!trimmed.startsWith('/') && !isWindows) return undefined",
    "  if (trimmed.split(isWindows ? /[\\\\/]+/ : /\\/+/).some((segment) => segment === '.' || segment === '..')) return undefined",
    '  return trimmed',
    '}',
    '',
    'function readSubagentTranscriptPath(record: { sessionFile?: unknown; session_file?: unknown } | undefined, id: string, ompPackage: SubagentOmpPackage | undefined = subagentRoster?.ompPackage): string | undefined {',
    '  const raw = record?.sessionFile ?? record?.session_file',
    "  if (raw !== undefined && raw !== null && (typeof raw !== 'string' || raw.trim() !== '')) return normalizeSubagentTranscriptPath(raw)",
    '  if (!isOmpRuntime()) return undefined',
    '  try {',
    '    return normalizeSubagentTranscriptPath(ompPackage?.AgentRegistry?.global?.()?.get?.(id)?.sessionFile)',
    '  } catch {',
    '    return undefined',
    '  }',
    '}'
  ]
}
