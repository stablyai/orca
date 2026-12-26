const SESSION_ID = /^session_[A-Za-z0-9]{8,100}$/
const SESSION_LINK = /^(?:https:\/\/claude\.ai\/code\/)?session_[A-Za-z0-9]{8,100}(?:[/?#]\S*)?$/

export function isClaudeCloudSessionId(value: string): boolean {
  return SESSION_ID.test(value)
}

/** `claude --cloud=<such a text>` attaches to that session instead of starting one. */
export function namesClaudeCloudSession(text: string): boolean {
  return SESSION_LINK.test(text.trim())
}

export function claudeCloudSessionUrl(sessionId: string): string {
  return `https://claude.ai/code/${sessionId}`
}
