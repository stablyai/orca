export type BotCloseReviewState = {
  sourceSessionId: string
  sessionId: string
  startedAt: number
  inputVersion?: string
  status?: 'pending' | 'completed' | 'failed'
  settled?: boolean
}
