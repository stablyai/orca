// Deterministic tool-name and canonical-argument matching for correlating ACP tool calls to relay captures.
const MAX_CANONICAL_DEPTH = 6
const QUALIFIED_SEPARATORS = ['__', '/', ':', '.', '-', '_'] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const sanitizeNamePart = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, '_')

function candidateNameForms(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) {
    return []
  }
  const forms = [trimmed]
  const colonSplit = /^([^:\s]+(?::[^:\s]+)?):\s+/.exec(trimmed)?.[1]
  if (colonSplit && !forms.includes(colonSplit)) {
    forms.push(colonSplit)
  }
  const parenSplit = /^([^\s(]+)\s*\(/.exec(trimmed)?.[1]
  if (parenSplit && !forms.includes(parenSplit)) {
    forms.push(parenSplit)
  }
  return forms
}

/** Scores how closely an ACP tool call name/title matches an MCP `(serverName, toolName)` pair. */
export function scoreMcpToolNameMatch(
  acpName: string,
  serverName: string,
  toolName: string,
  aliases: readonly string[] = []
): number {
  const forms = candidateNameForms(acpName)
  if (forms.length === 0) {
    return 0
  }
  const servers = [serverName, ...aliases]
  const sanitizedToolLower = sanitizeNamePart(toolName).toLowerCase()
  let best = 0
  for (const form of forms) {
    const formLower = form.toLowerCase()
    const sanitizedFormLower = sanitizeNamePart(form).toLowerCase()
    for (const srv of servers) {
      if (form === `mcp__${srv}__${toolName}`) {
        return 4
      }
      const sanitizedSrvLower = sanitizeNamePart(srv).toLowerCase()
      if (
        formLower === `mcp__${sanitizedSrvLower}__${sanitizedToolLower}` ||
        sanitizedFormLower === `mcp__${sanitizedSrvLower}__${sanitizedToolLower}`
      ) {
        best = Math.max(best, 3)
      }
      for (const sep of QUALIFIED_SEPARATORS) {
        if (form === `${srv}${sep}${toolName}`) {
          best = Math.max(best, 4)
        } else if (
          formLower === `${srv.toLowerCase()}${sep}${toolName.toLowerCase()}` ||
          formLower === `${sanitizedSrvLower}${sep}${sanitizedToolLower}`
        ) {
          best = Math.max(best, 3)
        }
      }
    }
    if (form === toolName) {
      best = Math.max(best, 2)
    } else if (sanitizedFormLower === sanitizedToolLower) {
      best = Math.max(best, 1)
    }
  }
  return best
}

function canonicalizeValue(value: unknown, depth = 0): unknown {
  if (depth >= MAX_CANONICAL_DEPTH || value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, depth + 1))
  }
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const child = (value as Record<string, unknown>)[key]
    if (child !== undefined) {
      sorted[key] = canonicalizeValue(child, depth + 1)
    }
  }
  return sorted
}

function normalizeInputObject(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return JSON.parse(trimmed)
      } catch {
        return value
      }
    }
  }
  return value
}

function isEmptyArgs(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (isRecord(value) && Object.values(value).every((v) => v === undefined))
  )
}

/** Scores argument agreement between an ACP tool call input and a captured MCP `tools/call` payload. */
export function scoreToolArguments(acpInput: unknown, relayArgs: unknown): number {
  const normalizedInput = normalizeInputObject(acpInput)
  if (isEmptyArgs(normalizedInput) && isEmptyArgs(relayArgs)) {
    return 2
  }
  if (normalizedInput === undefined || normalizedInput === null) {
    return 0
  }
  try {
    const left = canonicalizeValue(normalizedInput)
    const right = canonicalizeValue(relayArgs ?? {})
    if (JSON.stringify(left) === JSON.stringify(right)) {
      return 2
    }
    if (isRecord(left) && isRecord(right)) {
      const [smaller, larger] =
        Object.keys(left).length <= Object.keys(right).length ? [left, right] : [right, left]
      const keys = Object.keys(smaller)
      if (
        keys.length > 0 &&
        keys.every((k) => JSON.stringify(smaller[k]) === JSON.stringify(larger[k]))
      ) {
        return 1
      }
    }
  } catch {
    return 0
  }
  return -1
}
