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
