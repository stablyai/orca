import type {
  AutomationDispatchResult,
  AutomationRun
} from '#shared/automations/history/automation-run'
import { automationRunRecency } from '#shared/automations/history/automation-session-reuse'
import type { SessionTabClosingPart } from '../../runtime/session-lifecycle/close/session-tab-closing-part'
import type { TerminalViewsPart } from '../../runtime/terminal/view/terminal-views-part'
import type { SavedSessions } from '../../runtime/workspaces/session-hosts/saved-sessions-contract'
import type { Store } from '../../persistence/loading-store/store'
import { runOwnHandle, type RunOwnHandleRuntime } from './runtime-run-terminal-retention'
import { runTabWasFocused } from './run-terminal-workspace-session'
import {
  AGENT_HOOKS_REVIEW_BLOCKED_ERROR,
  type AutomationRunTerminalHost
} from '../observation/runtime-terminal-run-observer'

type HookReviewTerminalHost = RunOwnHandleRuntime & {
  parts: {
    input: AutomationRunTerminalHost['parts']['input']
    sessions: Pick<SavedSessions, 'getWorkspaceSessionForWorktree'>
    tabClose: Pick<SessionTabClosingPart, 'closeTerminal'>
    views: Pick<TerminalViewsPart, 'readTerminalClientUse'>
  }
}

async function isStillOnHookReview(
  runtime: HookReviewTerminalHost,
  handle: string
): Promise<boolean> {
  try {
    const wait = await runtime.parts.input.waitForTerminal(handle, {
      condition: 'tui-idle',
      timeoutMs: 250
    })
    return wait.blockedReason === 'agent-hooks-review-prompt'
  } catch {
    return false
  }
}

/** Earlier runs wait on the same hook review, so their unused tabs can be closed. */
export async function closeEarlierHookReviewRunTerminals(
  deps: {
    store: Pick<Store, 'listAutomationRuns'>
    runtime: HookReviewTerminalHost
    markDispatchResult: (result: AutomationDispatchResult) => Promise<AutomationRun>
  },
  latest: AutomationRun
): Promise<void> {
  const { runtime } = deps
  const stale = deps.store
    .listAutomationRuns(latest.automationId)
    .filter(
      (run) =>
        run.error === AGENT_HOOKS_REVIEW_BLOCKED_ERROR &&
        automationRunRecency(run) < automationRunRecency(latest)
    )
  for (const run of stale) {
    // Leave a pane that now holds another process, may have been used, or moved past the prompt.
    const handle = runOwnHandle(runtime, run)
    if (
      !handle ||
      !run.terminalPtyId ||
      runtime.parts.views.readTerminalClientUse(run.terminalPtyId) !== 'unused' ||
      !(await isStillOnHookReview(runtime, handle)) ||
      // The user may type in or open the tab while the prompt probe is pending.
      runtime.parts.views.readTerminalClientUse(run.terminalPtyId) !== 'unused' ||
      runTabWasFocused(runtime.parts.sessions, run)
    ) {
      continue
    }
    try {
      await runtime.parts.tabClose.closeTerminal(handle)
      await deps.markDispatchResult({
        runId: run.id,
        status: run.status,
        error: run.error,
        terminalSessionId: null,
        terminalPaneKey: null,
        terminalPtyId: null
      })
    } catch (error) {
      console.warn('[automations] could not close a run stuck on hook review:', error)
    }
  }
}
