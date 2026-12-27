/** A plain runtime refusal carries its stable code in `message` when the host wraps it as runtime_error. */
export function failedSessionTabCloseCode(error: { code: string; message: string }): string {
  return error.code === 'runtime_error' ? error.message : error.code
}

export type MobileSessionTabCloseFailure = 'desktop-not-ready' | 'pinned' | 'generic'

/** Which toast a refused session-tab close should show; unknown codes keep the existing generic copy. */
export function mobileSessionTabCloseFailure(code: string | undefined): MobileSessionTabCloseFailure {
  if (code === 'runtime_unavailable') {
    return 'desktop-not-ready'
  }
  if (code === 'session_tab_close_pinned') {
    return 'pinned'
  }
  return 'generic'
}
