export type KiroUsageDay = {
  sessionId: string
  day: string
  model: string
  projectKey: string
  projectLabel: string
  inOrca: boolean
  credits: number | null
}

export type KiroUsageSession = {
  sessionId: string
  lastActiveAt: string
}

export type KiroUsageFile = {
  path: string
  fingerprint: string
  cwd: string | null
  turns: {
    key: string
    timestamp: string
    model: string
    credits: number | null
  }[]
}
