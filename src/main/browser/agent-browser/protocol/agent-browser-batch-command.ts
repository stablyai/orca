import { BrowserError } from '../../browser-error'
import { isPlainRecord } from '#shared/validation/plain-record'

// A dispatched command may have succeeded even if its reply is incomplete.
export class UnreadableAgentBrowserReply extends BrowserError {
  constructor(error: string | BrowserError) {
    if (typeof error === 'string') {
      super('browser_error', error)
    } else {
      super(error.code, error.message, error.data)
    }
  }
}

// Only some commands accept "--". Batch parses user values from stdin without scanning for global options.
export const AGENT_BROWSER_BATCH_ARGS = ['batch', '--json'] as const

export function agentBrowserBatchInput(...commands: readonly (readonly string[])[]): string {
  // serde_json rejects lone surrogates; argv used to turn them into U+FFFD.
  return JSON.stringify(commands.map((command) => command.map((token) => token.toWellFormed())))
}

export type AgentBrowserEnvelope = { success?: boolean; data?: unknown; error?: string }

export type AgentBrowserRunOptions = {
  cliArgv?: boolean
  onDispatch?: () => void
  onFreshLaunch?: (step: number) => void
  onWarning?: (warning: string) => void
}

export type OnBrowserLaunch = (relaunched: boolean, step?: number) => void

type AgentBrowserBatchEntry = { result?: unknown }

/** Parses --json output; Orca's own one-command batch reply becomes the single-command envelope. */
export function parseAgentBrowserJsonOutput(
  stdout: string,
  { cliArgv = false, onFreshLaunch, onWarning }: AgentBrowserRunOptions = {},
  onBrowserLaunch?: OnBrowserLaunch
): AgentBrowserEnvelope {
  const parsed = JSON.parse(stdout)
  if (!Array.isArray(parsed)) {
    return withoutDaemonLifecycle(parsed, onBrowserLaunch)
  }
  // An argv `batch` is the caller's own (`exec batch`); its steps report their own failures.
  if (cliArgv) {
    return {
      success: true,
      data: parsed.map((entry: AgentBrowserBatchEntry, index: number) => ({
        ...entry,
        result: withoutLifecycle(entry?.result, onBrowserLaunch, onFreshLaunch, index)
      }))
    }
  }
  const [entry] = parsed
  if (typeof entry?.warning === 'string') {
    onWarning?.(entry.warning)
  }
  return withoutDaemonLifecycle(
    {
      success: entry?.success,
      data: entry?.result,
      error: entry?.error
    },
    onBrowserLaunch
  )
}

function withoutDaemonLifecycle(
  envelope: AgentBrowserEnvelope,
  onBrowserLaunch?: OnBrowserLaunch
): AgentBrowserEnvelope {
  const data = withoutLifecycle(envelope?.data, onBrowserLaunch)
  return data === envelope?.data ? envelope : { ...envelope, data }
}

// agent-browser 0.31+ adds its daemon's launch bookkeeping to every reply; it is not page data.
function withoutLifecycle(
  data: unknown,
  onBrowserLaunch?: OnBrowserLaunch,
  onFreshLaunch?: (step: number) => void,
  step?: number
): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('lifecycle' in data)) {
    return data
  }
  const { lifecycle, ...rest } = data
  if (isPlainRecord(lifecycle) && lifecycle.launched === true) {
    const relaunched = lifecycle.relaunchedBrowser === true
    onBrowserLaunch?.(relaunched, step)
    if (!relaunched && step !== undefined) {
      onFreshLaunch?.(step)
    }
  }
  return rest
}

/** agent-browser reports success with this warning when the page kept the element's state; warnings are joined by newlines. */
export function isAgentBrowserNoEffectWarning(warning: string): boolean {
  return /^effect_not_observed:/m.test(warning)
}

/** Every snapshot form (plain, --full, --delta) answers with `snapshot`; annotated screenshots with `annotations`. */
export function agentBrowserResultMintsRefs(data: unknown): boolean {
  if (Array.isArray(data)) {
    // An `exec batch` reply mints refs through any snapshot step that ran.
    return data.some(
      (step: AgentBrowserBatchEntry & { success?: boolean }) =>
        step?.success === true && agentBrowserResultMintsRefs(step.result)
    )
  }
  if (!data || typeof data !== 'object') {
    return false
  }
  return 'snapshot' in data || ('annotations' in data && Array.isArray(data.annotations))
}

/** "Unknown ref" for a ref never issued; 0.39+ says "Stale ref for role=…" or "Could not locate element with role=…" once its element is gone, and "Ref @eN is from a document that is no longer loaded" after navigation. */
export function isAgentBrowserStaleRefError(message: string): boolean {
  return /unknown ref|stale ref|ref not found|element not found: @e|could not locate element with role=|is from a document that is no longer loaded/i.test(
    message
  )
}
