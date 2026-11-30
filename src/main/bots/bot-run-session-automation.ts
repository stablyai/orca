// Which automation started a bot's conversation. A bot-home run opens in the bot's own home, not an
// automation workspace, so its record names no automation; the launch of that conversation does.
const MAX_NOTED = 500
const automationBySession = new Map<string, string>()

export function noteAutomationOfSession(sessionId: string, automationId: string): void {
  automationBySession.delete(sessionId)
  automationBySession.set(sessionId, automationId)
  const oldest = automationBySession.keys().next()
  if (automationBySession.size > MAX_NOTED && !oldest.done) {
    automationBySession.delete(oldest.value)
  }
}

export function automationOfSession(sessionId: string): string | undefined {
  return automationBySession.get(sessionId)
}
