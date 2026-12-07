export type AgentSecretApprovalRequest = {
  id: string
  title: string
  message: string
  detail: string
  denyLabel: string
  allowLabel: string
  createdAt: number
}

export type ParsedApprovalDetail = {
  scope?: string
  profile?: string
  secrets: string[]
  command?: string
  notes: string[]
}

function unescapeCommandDisplay(raw: string): string {
  // Only unescape single `\u000a` / `\u0009` sequences produced by escapeForApprovalDisplay,
  // preserving literal `\\u000a` (even number of backslashes stays literal).
  return raw.replace(/(\\+)u00(0a|0d|09)/gi, (match, slashes: string, code: string) => {
    if (slashes.length % 2 === 0) {
      return match
    }
    const prefix = slashes.slice(0, -1)
    const lower = code.toLowerCase()
    if (lower === '0a') {
      return `${prefix}\n`
    }
    if (lower === '09') {
      return `${prefix}  `
    }
    return prefix
  })
}

/** Parses structured lines from `detail` so the native Orca modal can render badges and code blocks. */
export function parseApprovalDetail(detail: string): ParsedApprovalDetail {
  const result: ParsedApprovalDetail = { secrets: [], notes: [] }
  const lines = detail.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    if (line.startsWith('Scope:')) {
      result.scope = line.slice('Scope:'.length).trim()
      continue
    }
    if (line.startsWith('Profile:')) {
      result.profile = line.slice('Profile:'.length).trim()
      continue
    }
    if (line.startsWith('Secrets:')) {
      const list = line
        .slice('Secrets:'.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      result.secrets.push(...list)
      continue
    }
    if (line.startsWith('Command:')) {
      result.command = unescapeCommandDisplay(line.slice('Command:'.length).trim())
      continue
    }
    result.notes.push(line)
  }
  return result
}
