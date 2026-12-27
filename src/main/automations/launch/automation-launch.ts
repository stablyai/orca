import type {
  Automation,
  AutomationBotResultsTo
} from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationPrecheckResult,
  AutomationPrecheckRunState,
  AutomationRun,
  AutomationRunDelivery,
  AutomationRunOutputSnapshot,
  AutomationRunSetupSkippedReason
} from '../../../shared/automations/history/automation-run'
import type { AutomationBotRunTarget } from '../bot-run-target'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import type { AutomationLaunchGate } from './automation-launch-gate'
import type { AutomationRunFailureCodeFields } from '../../../shared/automations/history/automation-run-failure-copy'

const MAX_HEADLESS_OUTPUT_SNAPSHOT_CHARS = 256 * 1024

/** An event run meant for its thread that got none: no thread on the event, or an older cloud. */
export function missedItsThread(
  automation: Pick<Automation, 'bot'>,
  run: Pick<AutomationRun, 'trigger'>,
  resultsTo: AutomationBotResultsTo
): boolean {
  return resultsTo === 'none' && automation.bot?.resultsTo === 'thread' && run.trigger === 'event'
}

export type AutomationLaunch = {
  sessionKind?: 'terminal' | 'chat'
  chatSessionId?: string | null
  workspaceId: string
  workspaceDisplayName?: string | null
  terminalSessionId: string | null
  terminalPaneKey?: string | null
  terminalPtyId?: string | null
  /** Settles once a newly opened terminal's prompt is handed over, or with why it was not; never rejects. */
  delivery?: Promise<{ error: string | null }>
  setupSkippedReason?: AutomationRunSetupSkippedReason
  setupSkippedContent?: AutomationDispatchResult['setupSkippedContent']
  completion?: Promise<
    {
      status: 'completed' | 'dispatch_failed'
      outputSnapshot?: AutomationRunOutputSnapshot | null
      error?: string | null
      notStarted?: true
      retryableStartFailure?: true
      /** The precheck gate's outcome when the completion is the first place it is recorded. */
      precheckState?: AutomationPrecheckRunState | null
      /** The artifact check's outcome when the completion is the first place it is recorded. */
      artifactCheckResult?: AutomationPrecheckResult | null
      /** How the run's result delivery ended; absent when the surface has no delivery step. */
      delivery?: AutomationRunDelivery | null
    } & AutomationRunFailureCodeFields
  >
}

/** Launches a run in main. */
export type AutomationMainLauncher<Target> = ((request: {
  automation: Automation
  run: AutomationRun
  target: Target
  /** Ask it right before starting an agent, sending its prompt or delivering results: a run that
   *  already failed (a launch step timed out) must not act late. */
  gate: AutomationLaunchGate
}) => Promise<AutomationLaunch>) & {
  /** Preload lazy launch modules before the final synchronous admission check. */
  prepare?: () => Promise<void>
}

export type AutomationLauncher = AutomationMainLauncher<AutomationRepoRunTarget>

/** Bot runs always launch in main: the bot's session needs no window. */
export type AutomationBotLauncher = AutomationMainLauncher<AutomationBotRunTarget>

/** Main's terminal launcher; `available` is false while no window graph can hold run terminals. */
export type AutomationTerminalLauncher = {
  launch: AutomationLauncher
  available(): boolean
}

/** The launch fields a run update may carry; the handoff promises stay launch-side. */
export function automationLaunchDispatchFields(launch: AutomationLaunch) {
  const { delivery: _delivery, completion: _completion, ...fields } = launch
  return fields
}

export class AutomationRunLaunchError extends Error {
  constructor(
    message: string,
    readonly target?: AutomationLaunch
  ) {
    super(message)
  }
}

/** Transient pre-start failure (e.g. unreachable kept relay) that a one-time wait may retry with backoff. */
export class AutomationRetryableStartError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AutomationRetryableStartError'
  }
}

export function createAutomationOutputSnapshotBuffer(): {
  append: (chunk: string) => void
  snapshot: () => AutomationRunOutputSnapshot | null
} {
  const chunks: string[] = []
  let totalChars = 0
  let truncated = false

  return {
    append(chunk): void {
      if (!chunk) {
        return
      }
      chunks.push(chunk)
      totalChars += chunk.length
      let overflowChars = totalChars - MAX_HEADLESS_OUTPUT_SNAPSHOT_CHARS
      while (overflowChars > 0 && chunks.length > 0) {
        const firstChunk = chunks[0]!
        if (firstChunk.length <= overflowChars) {
          chunks.shift()
          totalChars -= firstChunk.length
          overflowChars -= firstChunk.length
          truncated = true
          continue
        }
        chunks[0] = firstChunk.slice(overflowChars)
        totalChars -= overflowChars
        truncated = true
        overflowChars = 0
      }
    },
    snapshot(): AutomationRunOutputSnapshot | null {
      const content = chunks.join('').trim()
      if (!content) {
        return null
      }
      return {
        format: 'plain_text',
        content,
        capturedAt: Date.now(),
        truncated
      }
    }
  }
}
