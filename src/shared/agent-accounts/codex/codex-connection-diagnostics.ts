export type CodexConnectionCheck = 'passed' | 'warning' | 'failed' | 'not-checked'

export type CodexConnectionDiagnostics = {
  http: CodexConnectionCheck
  websocket: CodexConnectionCheck
}
