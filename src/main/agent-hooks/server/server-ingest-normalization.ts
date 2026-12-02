import {
  retainOpenCodeWriterTopology,
  retainTmuxHookWriterTopology
} from './cli-writer-observation'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { AgentHookAttributionDiagnostics } from '../../../shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import { buildSpoolHookBody } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import type { SpoolRecord } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import {
  checkHookOwnerPresence,
  restateHookRoot
} from '../../../shared/agent-hook-listener/presence/agent-hook-owner-presence'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { withStopTranscriptReadsSkipped } from '../../../shared/agent-hook-listener/transcript-lines'
import { droidStopTranscriptPath } from '../../../shared/agent-hook-listener/providers/droid/droid-turn-outcome'
import {
  isAgentHookSource,
  type AgentHookSource
} from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  bindOpenCodeTuiSession,
  isOpenCodeSharedServerPost
} from '../../../shared/agent-hook-listener/opencode-session-registry'
import type { EnrichedAgentHookEventPayload, NormalizedLocalHook } from './server-types'
import type { AgentHookServerTmuxStatus } from './server-tmux-status'
import { AgentHookServerHookRowFiling } from './server-hook-row-filing'
import { getClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'

import {
  type PrefetchedRolloutReads,
  withPrefetchedRolloutReads
} from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import {
  CodexHookRolloutPrefetcher,
  prefetchCodexHookRolloutReadsWithin
} from '../../../shared/agent-hook-listener/providers/codex/codex-hook-rollout-prefetch'

export abstract class AgentHookServerIngestNormalization extends AgentHookServerHookRowFiling {
  protected readonly codexRolloutPrefetcher = new CodexHookRolloutPrefetcher()

  protected readonly attributionDiagnostics = new AgentHookAttributionDiagnostics()
  /** Panes whose owner an undecided hook challenged: until that hook is admitted or refused, the
   *  owner's exit neither answers for the pane nor is forgotten. */
  protected readonly undecidedOwnerChallenges = new Map<string, number>()

  /** HTTP and spool hooks share one ownership preflight before provider folds; a drain passes
   *  the one answer deadline all its records share. */
  protected checkHookOwner(
    source: AgentHookSource,
    body: unknown,
    answerBy?: number
  ): Promise<unknown> | undefined {
    const challenges = this.undecidedOwnerChallenges
    let challenged: string | undefined
    const read = this.readHookRootEvidence
    const pending = checkHookOwnerPresence(
      this.state,
      source,
      body,
      this.env,
      (paneKey) => {
        challenged = this.resolvePaneKeyAlias(paneKey)
        challenges.set(challenged, (challenges.get(challenged) ?? 0) + 1)
        return this.checkAgentPresence(paneKey)
      },
      read && {
        read,
        answerBy,
        // A late answer re-applies the pane's current row with the authority it settles.
        reconcile: (completion) => {
          const event = this.statusHooksEnabled
            ? restateHookRoot(this.state, completion)
            : undefined
          if (event) {
            this.applyNormalizedStatus(event)
          }
        }
      }
    )
    // The caller admits or refuses the hook as soon as this settles, with no await in between.
    return pending?.finally(() => {
      if (!challenged) {
        return
      }
      const remaining = (challenges.get(challenged) ?? 1) - 1
      if (remaining > 0) {
        challenges.set(challenged, remaining)
      } else {
        challenges.delete(challenged)
      }
    })
  }

  protected override applyNormalizedStatus(
    ...args: Parameters<AgentHookServerTmuxStatus['applyNormalizedStatus']>
  ): EnrichedAgentHookEventPayload | undefined {
    const applied = super.applyNormalizedStatus(...args)
    const [incoming, , origin = 'hook'] = args
    // Claude can still block the prompt after this hook, and its idle may already have landed.
    if (
      applied?.payload.agentType === 'claude' &&
      origin === 'hook' &&
      incoming.hookEventName === 'UserPromptSubmit' &&
      this.programStatusFacets.claimPrompt(applied.paneKey)
    ) {
      this.settleClaudePromptBlocked(applied)
    }
    return applied
  }

  protected setClaudeBackgroundEvidence(
    paneKey: string,
    runningTasks: readonly string[] | undefined,
    hasActiveCron: boolean
  ): void {
    if (runningTasks) {
      this.state.claudeRunningNonAgentTasksByPaneKey.set(paneKey, runningTasks)
    } else {
      this.state.claudeRunningNonAgentTasksByPaneKey.delete(paneKey)
    }
    if (hasActiveCron) {
      this.state.claudeActiveSessionCronPaneKeys.add(paneKey)
    } else {
      this.state.claudeActiveSessionCronPaneKeys.delete(paneKey)
    }
  }

  /** Never scans a transcript on the event loop: a skipped Stop-text read comes back as a path. */
  protected normalizeLocalHookPayload(
    source: AgentHookSource,
    body: unknown,
    isReplay = false
  ): NormalizedLocalHook {
    const { value, skipped } = withStopTranscriptReadsSkipped(() =>
      this.normalizeLocalHookPayloadNow(source, body, isReplay)
    )
    const event = value.event && this.fileHookRow(value.event)
    retainTmuxHookWriterTopology(event, body)
    const droidVerdictTranscriptPath = droidStopTranscriptPath(source, event, body)
    return { ...value, event, stopTranscriptPath: skipped.at(-1), droidVerdictTranscriptPath }
  }

  private normalizeLocalHookPayloadNow(
    source: AgentHookSource,
    body: unknown,
    isReplay: boolean
  ): NormalizedLocalHook {
    if (source !== 'claude' || typeof body !== 'object' || body === null) {
      const event = normalizeHookPayload(this.state, source, body, this.env, {
        admitOpenCodeTui: (identity) => {
          const disposition = this.getAgentStatusDisposition(identity.paneKey, {
            ...identity,
            source,
            isReplay
          })
          if (disposition === 'restart') {
            this.observations.rebind(identity.paneKey)
          }
          return disposition !== 'suppress'
        }
      })
      retainOpenCodeWriterTopology(event, source, body)
      if (
        event &&
        event.hookEventName === 'SessionStart' &&
        isOpenCodeSharedServerPost(source, body)
      ) {
        this.kickOpenCodeBinder()
      }
      return {
        event,
        onAccepted: () =>
          bindOpenCodeTuiSession(this.state, source, body, event?.providerSession?.id)
      }
    }
    const rawPaneKey = (body as Record<string, unknown>).paneKey
    const paneKey = typeof rawPaneKey === 'string' ? rawPaneKey.trim() : ''
    if (!paneKey) {
      return { event: normalizeHookPayload(this.state, source, body, this.env, { isReplay }) }
    }
    const previousRunningTask = this.state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
    const previousActiveCron = this.state.claudeActiveSessionCronPaneKeys.has(paneKey)
    const event = normalizeHookPayload(this.state, source, body, this.env, { isReplay })
    const transcriptPath = event?.providerSession?.transcriptPath
    if (transcriptPath) {
      // A wrapper's CLAUDE_CONFIG_DIR is only visible here; History scans it too (#23505).
      getClaudeObservedConfigDirs()?.observeTranscriptPath(transcriptPath)
    }
    const nextRunningTask = this.state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
    const nextActiveCron = this.state.claudeActiveSessionCronPaneKeys.has(paneKey)
    this.setClaudeBackgroundEvidence(paneKey, previousRunningTask, previousActiveCron)
    if (!event || event.paneKey !== paneKey) {
      return { event }
    }
    // Nested CLIs inherit pane keys; rejected status must not change the owner's background-work gate.
    return {
      event,
      onAccepted: () => this.setClaudeBackgroundEvidence(paneKey, nextRunningTask, nextActiveCron)
    }
  }

  /** Normalizes and applies one local hook; returns the row that owns its tool call, if any. */
  protected ingestLocalHook(
    source: AgentHookSource,
    aliasedBody: unknown
  ): NormalizedLocalHook['event'] {
    const normalized = this.normalizeLocalHookPayload(source, aliasedBody)
    if (source === 'muse' && !normalized.event) {
      this.rearmIgnoredMuseHook(aliasedBody)
    }
    const statusDisposition = normalized.event
      ? this.getAgentStatusDisposition(normalized.event.paneKey, {
          source,
          hookEventName: normalized.event.hookEventName,
          isReplay: normalized.event.isReplay,
          hasExplicitPrompt: normalized.event.hasExplicitPrompt,
          opensTurn: normalized.event.opensTurn,
          launchToken: normalized.event.launchToken,
          localProcess: normalized.event.agentPresence?.process,
          rootEvidenceUnavailable: this.readHookRootEvidence === undefined
        })
      : 'suppress'
    let toolCallOwner: NormalizedLocalHook['event'] = null
    if (normalized.event && statusDisposition !== 'suppress') {
      const restartedAuthority =
        statusDisposition === 'restart' && source === 'omp'
          ? this.restoreRetiredStatusRestart(normalized.event.paneKey)
          : undefined
      const event =
        statusDisposition === 'restart'
          ? {
              ...normalized.event,
              launchToken: undefined,
              ...(restartedAuthority
                ? {
                    ...restartedAuthority,
                    tabId: parsePaneKey(restartedAuthority.paneKey)?.tabId
                  }
                : {})
            }
          : normalized.event
      if (statusDisposition === 'restart') {
        // A new session must not inherit the retired one's observation order.
        this.observations.rebind(event.paneKey)
      }
      this.recordCurrentAuthorityObservation(event)
      toolCallOwner = event
      const enriched = this.applyLocalHookAndReply(source, aliasedBody, event, normalized)
      if (enriched) {
        this.checkAgentPresenceAfterHook(event, enriched)
        this.scheduleTranscriptPoll(source, aliasedBody, enriched)
      }
    }
    return toolCallOwner
  }

  // Spool records are durable replay evidence, not a live observation.
  protected ingestSpoolRecord(record: SpoolRecord, answerBy?: number): Promise<void> | void {
    if (!isAgentHookSource(record.source)) {
      return
    }
    const token = this.token
    const statusHookGeneration = this.statusHookGeneration
    const apply = (reads?: PrefetchedRolloutReads) => {
      try {
        if (
          !this.statusHooksEnabled ||
          this.token !== token ||
          this.statusHookGeneration !== statusHookGeneration
        ) {
          throw new Error('Status hook spool replay interrupted')
        }
        withPrefetchedRolloutReads(reads, () => this.applySpoolHook(record, body))
      } finally {
        reads?.batch.release()
      }
    }
    const body = this.normalizeHookBodyPaneKeyAlias(buildSpoolHookBody(record))
    const pending = this.checkHookOwner(record.source, body, answerBy)
    if (record.source === 'codex') {
      // Replayed Codex hooks read live rollouts too; keep those opens off the main thread (#43539).
      return Promise.resolve(pending)
        .then(() => prefetchCodexHookRolloutReadsWithin(this.state, body))
        .then(apply)
    }
    return pending ? pending.then(() => apply()) : apply()
  }

  private applySpoolHook(record: SpoolRecord, body: unknown): void {
    if (!isAgentHookSource(record.source)) {
      return
    }
    const normalized = this.normalizeLocalHookPayload(record.source, body, true)
    if (!normalized.event) {
      return
    }
    const exit = this.agentExitedAtByPaneKey.get(this.resolvePaneKeyAlias(normalized.event.paneKey))
    // Whole-second spool timestamps prove pre-exit ownership only with a full second of separation.
    if (exit && record.receivedAt + 1000 <= exit.at) {
      return
    }
    const replay = { ...normalized.event, isReplay: true as const }
    const statusDisposition = this.getAgentStatusDisposition(replay.paneKey, {
      source: record.source,
      hookEventName: replay.hookEventName,
      isReplay: true,
      hasExplicitPrompt: replay.hasExplicitPrompt,
      launchToken: replay.launchToken
    })
    if (statusDisposition === 'suppress') {
      return
    }
    const event = statusDisposition === 'restart' ? { ...replay, launchToken: undefined } : replay
    if (statusDisposition === 'restart') {
      this.observations.rebind(event.paneKey)
    }
    this.recordCurrentAuthorityObservation(event)
    const enriched = this.applyReplayedHookAndReply(event, normalized, record.receivedAt)
    // Replay defers children whose rollout path is unresolved; only the poll finds and reads them.
    if (enriched && record.source === 'codex') {
      this.requestReplayTranscriptPoll(body, enriched)
    }
    if (event.payload.state !== 'done') {
      this.withdrawReplayObservation(this.resolvePaneKeyAlias(event.paneKey))
    }
  }
}
