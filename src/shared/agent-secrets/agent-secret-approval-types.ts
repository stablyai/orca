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
  return raw
    .replace(/\\u000a/gi, '\n')
    .replace(/\\u000d/gi, '')
    .replace(/\\u0009/gi, '  ')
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
