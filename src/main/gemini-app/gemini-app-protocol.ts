// Local protocol and session state for the Windows Gemini App UI Automation bridge.

export type GeminiAppHelperErrorCode =
  | 'helper_missing'
  | 'helper_process'
  | 'invalid_request'
  | 'app_not_running'
  | 'surface_not_prepared'
  | 'ambiguous_window'
  | 'logged_out'
  | 'account_changed'
  | 'busy'
  | 'approval_pending'
  | 'tree_drift'
  | 'delivery_unconfirmed'
  | 'framing_error'
  | 'timeout'
  | 'cancelled'

export class GeminiAppHelperError extends Error {
  constructor(
    readonly code: GeminiAppHelperErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'GeminiAppHelperError'
  }
}

export type GeminiAppSurfaceProbe = {
  conversation: string
  composerText: string
  busy: boolean
  approvalPending: boolean
  loggedOut: boolean
  accountFingerprint: string
}

export type GeminiAppWindow = {
  pid: number
  hwnd: number
}

/** Local JSON-lines contract implemented by the Windows UI Automation helper process. */
export type GeminiAppHelperClient = {
  readonly pid: number
  readonly isRunning: boolean
  find(input?: { signal?: AbortSignal }): Promise<GeminiAppWindow>
  verify(input: { sessionId: string; signal?: AbortSignal }): Promise<GeminiAppSurfaceProbe>
  insert(input: {
    sessionId: string
    conversation: string
    tag: string
    text: string
    signal?: AbortSignal
  }): Promise<void>
  send(input: {
    sessionId: string
    conversation: string
    tag: string
    signal?: AbortSignal
  }): Promise<void>
  wait(input: {
    sessionId: string
    conversation: string
    tag: string
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<void>
  read(input: {
    sessionId: string
    conversation: string
    tag: string
    signal?: AbortSignal
  }): Promise<{ segments: readonly string[] }>
  close(): Promise<boolean>
}

export function formatGeminiAppDelimiters(tag: string): { begin: string; end: string } {
  return {
    begin: `ORCA-BEGIN-${tag}`,
    end: `ORCA-END-${tag}`
  }
}

export function frameGeminiAppPrompt(text: string, tag: string): string {
  const { begin, end } = formatGeminiAppDelimiters(tag)
  return (
    `${text}\n\nReturn the final answer as plain text. ` +
    `Start with ${begin} and finish with ${end}, each on its own line. ` +
    `Include source links when relevant.`
  )
}
