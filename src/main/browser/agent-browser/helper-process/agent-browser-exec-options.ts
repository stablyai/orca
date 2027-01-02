import type { BrowserError } from '../../browser-error'

// Exceed agent-browser's internal navigation (30s) and default wait (25s) timeouts.
export const AGENT_BROWSER_EXEC_TIMEOUT_MS = 90_000

export type AgentBrowserExecOptions = {
  envOverrides?: NodeJS.ProcessEnv
  timeoutMs?: number
  timeoutError?: BrowserError
  connectOnly?: boolean
  /** The caller owns stdin, so the command goes as argv; only for Orca-authored tokens. */
  stdinText?: string
  /** Send tokens as argv so global options apply; only for Orca-authored or raw CLI tokens. */
  cliArgv?: boolean
  interceptStep?: 'snapshot' | 'probe' | 'sync' | 'rollback'
  /** Runs even after a page dialog ended the command, to undo what an earlier step left. */
  afterInterruption?: boolean
  signal?: AbortSignal
  onWarning?: (warning: string) => void
}
