import { observeCodexExit } from '../../observations/codex-terminal-exit'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '#shared/agent-hook-listener/normalization/normalize-hook-payload'
import {
  bindOpenCodeTuiSession,
  isOpenCodeSharedServerPost
} from '#shared/agent-hook-listener/opencode-session-registry'
import type { ClaudeRunningNonAgentTask } from '#shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-inventory'
import { droidStopTranscriptPath } from '#shared/agent-hook-listener/providers/droid/droid-turn-outcome'
import { withStopTranscriptReadsSkipped } from '#shared/agent-hook-listener/transcript-lines'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import { getClaudeObservedConfigDirs } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { PaneStatusGate } from '../panes/pane-status-gate'
import {
  retainOpenCodeWriterTopology,
  retainTmuxHookWriterTopology
} from '../rows/cli-writer-observation'
import type { HookRowWorkspaceFiling } from '../rows/hook-row-workspace-filing'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { HookServerRun } from '../transport/hook-server-run'
import type { ChildWorkExpiry } from '../turns/child-work-expiry'
import type { TerminalModelWaits } from '../turns/terminal-model-waits'
import type { NormalizedLocalHook } from './normalized-local-hook'
import type { OpenCodeSessionBindingLoop } from './opencode-session-binding-loop'

/** Reads a local hook's body into the event it reports. */
export class LocalHookNormalizer {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'state'>
      run: Pick<HookServerRun, 'env'>
      paneGate: Pick<PaneStatusGate, 'decide'>
      observations: Pick<AgentStatusObservationSequencer, 'rebind'>
      rowFiling: Pick<HookRowWorkspaceFiling, 'file'>
      childWorkExpiry: Pick<ChildWorkExpiry, 'followIgnoredHook'>
      modelWaits: Pick<TerminalModelWaits, 'followLocalHook'>
      openCodeSessionBinding: Pick<OpenCodeSessionBindingLoop, 'kick'>
    }
  ) {}

  /** Never scans a transcript on the event loop: a skipped Stop-text read comes back as a path. */
  normalize(
    source: AgentHookSource,
    body: unknown,
    isReplay = false,
    agentTypeOverride?: string
  ): NormalizedLocalHook {
    const { value, skipped } = withStopTranscriptReadsSkipped(() =>
      this.normalizeNow(source, body, isReplay, agentTypeOverride)
    )
    const event = value.event && this.parts.rowFiling.file(value.event)
    if (!value.event) {
      this.parts.childWorkExpiry.followIgnoredHook(source, body)
    }
    retainTmuxHookWriterTopology(event, body)
    const droidVerdictTranscriptPath = droidStopTranscriptPath(source, event, body)
    const hook = { ...value, event, stopTranscriptPath: skipped.at(-1), droidVerdictTranscriptPath }
    return this.parts.modelWaits.followLocalHook(source, hook)
  }

  private normalizeNow(
    source: AgentHookSource,
    body: unknown,
    isReplay: boolean,
    agentTypeOverride?: string
  ): NormalizedLocalHook {
    const { state } = this.parts.rows
    const { env } = this.parts.run
    if (source === 'codex' && !isReplay) {
      void observeCodexExit(state, body, env).catch(() =>
        console.warn('[pty] Codex exit identity unavailable')
      )
    }
    if (source !== 'claude' || typeof body !== 'object' || body === null) {
      const event = normalizeHookPayload(state, source, body, env, {
        isReplay,
        ...(agentTypeOverride ? { agentTypeOverride } : {}),
        admitOpenCodeTui: (identity) => {
          const disposition = this.parts.paneGate.decide(identity.paneKey, {
            ...identity,
            source,
            isReplay
          })
          if (disposition === 'restart') {
            this.parts.observations.rebind(identity.paneKey)
          }
          return disposition !== 'suppress'
        }
      })
      retainOpenCodeWriterTopology(event, source, body)
      if (event?.hookEventName === 'SessionStart' && isOpenCodeSharedServerPost(source, body)) {
        this.parts.openCodeSessionBinding.kick(source)
      }
      return {
        event,
        onAccepted: () => bindOpenCodeTuiSession(state, source, body, event?.providerSession?.id)
      }
    }
    const rawPaneKey = (body as Record<string, unknown>).paneKey
    const paneKey = typeof rawPaneKey === 'string' ? rawPaneKey.trim() : ''
    if (!paneKey) {
      return {
        event: normalizeHookPayload(state, source, body, env, {
          isReplay,
          ...(agentTypeOverride ? { agentTypeOverride } : {})
        })
      }
    }
    const previousRunningTask = state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
    const previousActiveCron = state.claudeActiveSessionCronPaneKeys.has(paneKey)
    const event = normalizeHookPayload(state, source, body, env, {
      isReplay,
      ...(agentTypeOverride ? { agentTypeOverride } : {})
    })
    const transcriptPath = event?.providerSession?.transcriptPath
    if (transcriptPath) {
      // A wrapper's CLAUDE_CONFIG_DIR is only visible here; History scans it too (#23505).
      getClaudeObservedConfigDirs()?.observeTranscriptPath(transcriptPath)
    }
    const nextRunningTask = state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
    const nextActiveCron = state.claudeActiveSessionCronPaneKeys.has(paneKey)
    setClaudeBackgroundEvidence(state, paneKey, previousRunningTask, previousActiveCron)
    if (!event || event.paneKey !== paneKey) {
      return { event }
    }
    // Nested CLIs inherit pane keys; rejected status must not change the owner's background-work gate.
    return {
      event,
      onAccepted: () => setClaudeBackgroundEvidence(state, paneKey, nextRunningTask, nextActiveCron)
    }
  }
}

function setClaudeBackgroundEvidence(
  state: HookListenerState,
  paneKey: string,
  runningTasks: readonly ClaudeRunningNonAgentTask[] | undefined,
  hasActiveCron: boolean
): void {
  if (runningTasks) {
    state.claudeRunningNonAgentTasksByPaneKey.set(paneKey, runningTasks)
  } else {
    state.claudeRunningNonAgentTasksByPaneKey.delete(paneKey)
  }
  if (hasActiveCron) {
    state.claudeActiveSessionCronPaneKeys.add(paneKey)
  } else {
    state.claudeActiveSessionCronPaneKeys.delete(paneKey)
  }
}
