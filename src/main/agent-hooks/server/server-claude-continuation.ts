import {
  type ClaudeSessionContinuationTracker,
  resolvePaneClaudeContinuation
} from '../../../shared/agent-hook-listener/claude-session-continuation'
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
