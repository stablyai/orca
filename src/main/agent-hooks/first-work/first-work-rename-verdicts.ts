import type { BranchNameWorkContext } from '../../../shared/source-control/ai/naming/branch-name-from-work'
import type {
  BranchAutoRenameDeferredReason,
  BranchAutoRenameIneligibleReason,
  BranchAutoRenameOutcome
} from '../../../shared/worktree/branch-auto-rename-attempt'
import type { AgentGenerationFailureOutput } from '../../text-generation/failures/agent-failure-output'
import type { FirstWorkAttempt, FirstWorkRenameVerdict } from './first-work-rename-attempts'
import type { GenerationTargetPreparation } from './first-work-generation-target'

/** What the generator names from: the event's prompt, or a click-time lookup. */
export type FirstWorkContextResolution =
  | { kind: 'context'; context: BranchNameWorkContext }
  | { kind: 'outcome'; outcome: BranchAutoRenameOutcome }
export type FirstWorkContextSource = () => Promise<FirstWorkContextResolution>

type RenameErrorSink = {
  setRenameError: (
    worktreeId: string,
    error: string | null,
    failureOutput?: AgentGenerationFailureOutput | null
  ) => void
}

export type FirstWorkVerdictBuilders = {
  stop: (
    reason: BranchAutoRenameIneligibleReason,
    log: string,
    clearError?: boolean
  ) => FirstWorkRenameVerdict
  defer: (reason: BranchAutoRenameDeferredReason, log: string) => FirstWorkRenameVerdict
  failed: (log: string, settles: boolean) => FirstWorkRenameVerdict
}

export function verdictBuilders(
  worktreeId: string,
  deps: RenameErrorSink
): FirstWorkVerdictBuilders {
  const logged = reportingVerdictBuilders((label, log) =>
    console.info(`[auto-branch-rename] ${label} (${log}) for ${worktreeId}`)
  )
  return {
    ...logged,
    stop: (reason, log, clearError = false) => {
      if (clearError) {
        deps.setRenameError(worktreeId, null)
      }
      return logged.stop(reason, log)
    }
  }
}

/** Builders that hand each verdict's log to `report` and leave the rename error alone. */
export function reportingVerdictBuilders(
  report: (label: 'skip' | 'retry-later' | 'failed', log: string) => void
): FirstWorkVerdictBuilders {
  return {
    stop: (reason, log) => {
      report('skip', log)
      return { outcome: { kind: 'ineligible', reason }, settles: true }
    },
    defer: (reason, log) => {
      report('retry-later', log)
      return { outcome: { kind: 'deferred', reason }, settles: false }
    },
    failed: (log, settles) => {
      report('failed', log)
      return { outcome: { kind: 'failed' }, settles }
    }
  }
}

/** Generation failures persist the error and back off; cancellation does neither.
 *  The error can quote the agent's stderr, so it reaches the rename error, never the log. */
export function failedGenerationVerdict(
  worktreeId: string,
  generated: { error: string; canceled?: boolean; failureOutput?: AgentGenerationFailureOutput },
  deps: RenameErrorSink
): FirstWorkRenameVerdict {
  if (generated.canceled) {
    console.info('[auto-branch-rename] retry-later (generation canceled)')
    return { outcome: { kind: 'deferred', reason: 'interrupted' }, settles: false }
  }
  deps.setRenameError(worktreeId, generated.error, generated.failureOutput ?? null)
  console.info('[auto-branch-rename] failed (generation failed)')
  return { outcome: { kind: 'failed' }, settles: false, generationFailed: true }
}

/** The generated slug is model output from the user's words, so it stays out of the log. */
export function noDistinctBranchNameVerdict(
  worktreeId: string,
  deps: RenameErrorSink
): FirstWorkRenameVerdict {
  deps.setRenameError(worktreeId, null)
  console.info('[auto-branch-rename] skip (no distinct unique branch name)')
  return { outcome: { kind: 'ineligible', reason: 'no-distinct-name' }, settles: true }
}

/** Taken names are listed after generation, so back off or each working event pays for another one. */
export function unlistedBranchNamesVerdict({
  defer
}: FirstWorkVerdictBuilders): FirstWorkRenameVerdict {
  // Git's error can quote the generated branch name.
  return { ...defer('interrupted', 'could not list taken branch names'), generationFailed: true }
}

/** A lookup that settled after expiry, replacement or supersession must not start generation. */
export async function resolveFirstWorkContext(
  source: FirstWorkContextSource,
  attempt: FirstWorkAttempt
): Promise<FirstWorkContextResolution> {
  const resolved = await source()
  if (resolved.kind === 'context' && !attempt.isCurrent()) {
    attempt.assertIncarnation()
    return { kind: 'outcome', outcome: { kind: 'deferred', reason: 'history-unreadable' } }
  }
  return resolved
}

/** A stopped distro defers quietly; setup and runtime-repair failures report and back off. */
export function unpreparedTargetVerdict(
  prepared: Exclude<GenerationTargetPreparation, { kind: 'ready' }>,
  worktreeId: string,
  environmentFailedHeadline: string,
  deps: RenameErrorSink,
  verdicts: FirstWorkVerdictBuilders
): FirstWorkRenameVerdict {
  if (prepared.kind === 'wsl-stopped') {
    return verdicts.defer('interrupted', `WSL distro ${prepared.distro} is not running`)
  }
  deps.setRenameError(
    worktreeId,
    prepared.kind === 'runtime-repair' ? prepared.error : environmentFailedHeadline
  )
  // Back off like a failed generation so each later working event does not re-run the setup.
  return {
    ...verdicts.failed(
      prepared.kind === 'runtime-repair'
        ? prepared.error
        : 'could not prepare generation environment',
      false
    ),
    generationFailed: true
  }
}
