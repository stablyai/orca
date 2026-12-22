export type CodexSettingsConflict = {
  runtime: string | null
  system: string | null
}

export type PendingSourceChange = {
  published?: boolean
  stagedFile?: string
  settings?: Record<string, string | null>
  registrations?: Record<string, Record<string, string>>
  before: string | null
  after: string
  sourceHomeKey: string
  mcpServers: string[]
  mcpServerRoot: boolean
}

export function readStoredMcpServers(stored: string[] | undefined): ReadonlySet<string> {
  return new Set((stored ?? []).filter((name): name is string => typeof name === 'string'))
}

export function readStoredRegistrations(
  stored: Record<string, Record<string, string>> | undefined
): Map<string, ReadonlyMap<string, string>> {
  const registrations = new Map<string, ReadonlyMap<string, string>>()
  for (const [key, fields] of Object.entries(stored ?? {})) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
      continue
    }
    registrations.set(
      key,
      new Map(
        Object.entries(fields).filter((entry): entry is [string, string] => {
          return typeof entry[1] === 'string'
        })
      )
    )
  }
  return registrations
}
