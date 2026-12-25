import {
  type ClaudeSessionContinuationTracker,
  heldByAnotherPane,
  resolvePaneClaudeContinuation
} from '../../../shared/agent-hook-listener/claude-session-continuation'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { tokenizeCommandLine } from '../../../shared/agent-status/process/agent-command-line-entrypoint'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'

/** Rebind only the captured local row; a newer report or server generation cancels the read. */
export async function followPaneClaudeContinuation(
  tracker: ClaudeSessionContinuationTracker,
  rows: ReadonlyMap<string, AgentHookEventPayload>,
  paneKey: string,
  current: () => boolean,
  publish: (event: AgentHookEventPayload) => void
): Promise<void> {
  const row = rows.get(paneKey)
  if (!row || row.connectionId !== null) {
    return
  }
  const next = await resolvePaneClaudeContinuation(tracker, rows, paneKey, current)
  if (next && current() && rows.get(paneKey) === row) {
    publish({
      ...row,
      providerSession: next,
      isReplay: true,
      hookEventName: undefined,
      hasExplicitPrompt: undefined
    })
  }
}

/** The session a pane shows again through `claude attach`, whose client fires no hooks (#24117):
 *  only the job that continues the pane's own previous session, named by its live command line. */
export async function findAttachedClaudeSession(
  tracker: ClaudeSessionContinuationTracker,
  rows: ReadonlyMap<string, AgentHookEventPayload>,
  previous: AgentHookEventPayload,
  current: () => boolean,
  readForegroundCommandLine: (paneKey: string) => Promise<string | null>
): Promise<AgentProviderSessionMetadata | null> {
  const { paneKey, providerSession } = previous
  // Disk first: a relaunch with no job behind it then costs no process-table read.
  const job = providerSession && (await tracker.resolveJob(providerSession, paneKey, current))
  if (!job) {
    return null
  }
  const tokens = tokenizeCommandLine((await readForegroundCommandLine(paneKey)) ?? '')
  const attachIndex = tokens.indexOf('attach')
  return attachIndex > 0 &&
    job.attachIds.includes(tokens[attachIndex + 1]) &&
    current() &&
    !heldByAnotherPane(rows, paneKey, job.session.id)
    ? job.session
    : null
}
