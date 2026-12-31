export type DshUsageEvent = {
  cacheCreationTokens: number
  eventKey: string
  timestamp: string
  model: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  totalTokens: number
}

export type DshUsageFile = {
  path: string
  mtimeMs: number
  size: number
}

export type DshUsagePersistedFile = DshUsageFile & {
  sessionId: string
  createdAt: number | null
  cwd: string | null
  events: DshUsageEvent[]
}
