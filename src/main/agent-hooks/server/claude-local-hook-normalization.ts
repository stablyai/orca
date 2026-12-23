// Claude hooks carry paneKey at the envelope level; nested CLIs inherit pane keys, so the
// background-work gate must be captured before normalization and re-applied on acceptance.

import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { getClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { NormalizedLocalHook } from './server-types'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'

/** Server-side callbacks the extracted claude path needs; the ingest class binds them to `this`. */
export type ClaudeLocalHookHost = {
  state: HookListenerState
  env: string
  setClaudeBackgroundEvidence(
    paneKey: string,
    runningTasks: readonly string[] | undefined,
    hasActiveCron: boolean
  ): void
}

export function normalizeClaudeLocalHookPayload(
  host: ClaudeLocalHookHost,
  source: AgentHookSource,
  body: unknown,
  isReplay: boolean
): NormalizedLocalHook {
  const rawPaneKey = (body as Record<string, unknown>).paneKey
  const paneKey = typeof rawPaneKey === 'string' ? rawPaneKey.trim() : ''
  if (!paneKey) {
    return { event: normalizeHookPayload(host.state, source, body, host.env, { isReplay }) }
  }
  const previousRunningTask = host.state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
  const previousActiveCron = host.state.claudeActiveSessionCronPaneKeys.has(paneKey)
  const event = normalizeHookPayload(host.state, source, body, host.env, { isReplay })
  const transcriptPath = event?.providerSession?.transcriptPath
  if (transcriptPath) {
    // A wrapper's CLAUDE_CONFIG_DIR is only visible here; History scans it too (#23505).
    getClaudeObservedConfigDirs()?.observeTranscriptPath(transcriptPath)
  }
  const nextRunningTask = host.state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
  const nextActiveCron = host.state.claudeActiveSessionCronPaneKeys.has(paneKey)
  host.setClaudeBackgroundEvidence(paneKey, previousRunningTask, previousActiveCron)
  if (!event || event.paneKey !== paneKey) {
    return { event }
  }
  // Nested CLIs inherit pane keys; rejected status must not change the owner's background-work gate.
  return {
    event,
    onAccepted: () => host.setClaudeBackgroundEvidence(paneKey, nextRunningTask, nextActiveCron)
  }
}
