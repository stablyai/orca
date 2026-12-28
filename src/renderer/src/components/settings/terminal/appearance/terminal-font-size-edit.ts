export const MIN_TERMINAL_FONT_SIZE = 10
export const MAX_TERMINAL_FONT_SIZE = 24

export function clampTerminalFontSize(value: number): number {
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, value))
}

/** Whether the field holds a value that has not been committed to settings. */
export function hasPendingTerminalFontSizeDraft(draft: string | null, current: number): boolean {
  if (draft === null) {
    return false
  }
  const value = Number.parseInt(draft, 10)
  return Number.isNaN(value) || clampTerminalFontSize(value) !== current
}

export function terminalFontSizeKeyAction(
  key: string,
  hasPendingDraft: boolean
): 'commit' | 'cancel' | null {
  if (key === 'Enter') {
    return 'commit'
  }
  if (key === 'Escape' && hasPendingDraft) {
    return 'cancel'
  }
  return null
}
