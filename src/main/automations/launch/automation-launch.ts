import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import type {
  Automation,
  AutomationBotResultsTo
} from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun,
  AutomationRunOutputSnapshot,
  AutomationRunSetupSkippedReason
} from '../../../shared/automations/history/automation-run'
import type { AutomationBotRunTarget } from '../bot-run-target'
import type { AutomationRepoRunTarget } from '../ownership/run-target-resolution'
import type { AutomationLaunchGate } from './automation-launch-gate'
import type {
  AutomationRunFailure,
  AutomationRunFailureCodeFields
} from '../../../shared/automations/history/automation-run-failure-copy'
import type { AutomationRunPlacement } from '#shared/automations/automation-runs-on'

const MAX_HEADLESS_OUTPUT_SNAPSHOT_CHARS = 256 * 1024

/** A deployment, say: nothing to answer in, so a run meant for its event's thread reports in the Chat. */
export function eventHasNoThread(event: AutomationRun['event']): boolean {
  return event !== undefined && !event.conversation && !event.subject
}

/** An event run meant for its thread that got none: an older cloud didn't bind it. */
export function missedItsThread(
  automation: Pick<Automation, 'bot'>,
  run: Pick<AutomationRun, 'trigger' | 'resultsTo'>,
  resultsTo: AutomationBotResultsTo
): boolean {
  // The choice the run was made with: an edit since then is for later runs.
  const meant = run.resultsTo ?? automation.bot?.resultsTo
  return resultsTo === 'none' && meant === 'thread' && run.trigger === 'event'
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
  /** The fleet host the run went to; absent for a run on this computer. */
  ranOn?: AutomationRunPlacement
  completion?: Promise<
    {
      status: 'completed' | 'dispatch_failed'
      outputSnapshot?: AutomationRunOutputSnapshot | null
      claudeChatTurn?: AutomationClaudeChatTurn
      error?: string | null
      notStarted?: true
      retryableStartFailure?: true
      /** Where the run ended, when a lost worker's run was placed again. */
      ranOn?: AutomationRunPlacement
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

export class AutomationRunLaunchError extends Error {
  readonly failure?: AutomationRunFailure

  constructor(
    message: string | AutomationRunFailure,
    readonly target?: AutomationLaunch
  ) {
    super(typeof message === 'string' ? message : message.error)
    if (typeof message !== 'string') {
      this.failure = message
    }
  }
}

/** Transient pre-start failure (e.g. unreachable kept relay) that the scheduler may retry with backoff. */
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
