import {
  retainOpenCodeWriterTopology,
  retainTmuxHookWriterTopology
} from './cli-writer-observation'
import type { HookRootEvidenceReader } from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence'
import { OpenCodeSessionBindingLoop } from './opencode-session-binding-loop'
import { TmuxPaneStatus } from './tmux-pane-status'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { AgentHookAttributionDiagnostics } from '../../../shared/agent-hook-listener/state/agent-hook-attribution-diagnostics'
import {
  buildSpoolHookBody,
  type SpoolRecord
} from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { HookOwnerChecks } from './hook-owner-checks'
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
import type {
  EnrichedAgentHookEventPayload,
  LocalHookAdmission,
  NormalizedLocalHook
} from './server-types'
import { AgentHookServerSavedStatus } from './server-saved-status'
import { getClaudeObservedConfigDirs } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'

import {
  ServerHookTranscriptPrefetch,
  type PrefetchedHookScope
} from './server-hook-transcript-prefetch'

export abstract class AgentHookServerIngestNormalization extends AgentHookServerSavedStatus {
  protected readonly openCodeSessionBinding = new OpenCodeSessionBindingLoop({
    hookState: () => this.state,
    localHookFilter: () => this.localHooks.allowLocalHook
  })

  protected readonly tmuxStatus: TmuxPaneStatus = new TmuxPaneStatus({
    canonical: this.canonicalStatus,
    agentIdentities: this.agentIdentities,
    localHooks: this.localHooks,
    authority: this.launchAuthority,
    env: () => this.env,
    isRetired: (paneKey, event) => this.paneGate.decide(paneKey, event) === 'suppress',
    clearPane: (paneKey, options) => this.clearPaneState(paneKey, options),
    commitRow: (before, after) => this.commitStatusRowMutation(before, after),
    rowsChanged: () => this.notifyStatusChangeListeners(),
    publish: (row) => this.emitEnrichedStatus(row),
    paneCleared: (clear) => this.subscribers.emitPaneCleared(clear)
  })

  setTmuxManagedPtyResolver(...args: Parameters<TmuxPaneStatus['setManagedPtyResolver']>): void {
    this.tmuxStatus.setManagedPtyResolver(...args)
  }

  protected readonly hookTranscriptPrefetch = new ServerHookTranscriptPrefetch()

  protected readonly attributionDiagnostics = new AgentHookAttributionDiagnostics()
  protected readonly ownerChecks = new HookOwnerChecks(this.state, {
    env: () => this.env,
    statusHooksEnabled: () => this.statusHooksEnabled,
    resolvePaneKey: (paneKey) => this.paneKeyAliases.resolve(paneKey),
    checkAgentPresence: (paneKey) => this.checkAgentPresence(paneKey),
    apply: (event) => this.applyNormalizedStatus(event)
  })

  setHookRootEvidenceReader(reader: HookRootEvidenceReader): void {
    this.ownerChecks.readRootEvidence = reader
  }

  protected override applyNormalizedStatus(
    ...args: Parameters<AgentHookServerSavedStatus['applyNormalizedStatus']>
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
      this.interrupts.settleClaudePromptBlocked(applied)
    }
    return applied
  }

  protected setClaudeBackgroundEvidence(
    paneKey: string,
    runningTasks: ReturnType<typeof this.state.claudeRunningNonAgentTasksByPaneKey.get>,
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
    const event = this.fileLocalHookRow(value.event, source, body)
    retainTmuxHookWriterTopology(event, body)
    const droidVerdictTranscriptPath = droidStopTranscriptPath(source, event, body)
    const hook = { ...value, event, stopTranscriptPath: skipped.at(-1), droidVerdictTranscriptPath }
    return this.modelWaits.followLocalHook(source, hook)
  }

  private normalizeLocalHookPayloadNow(
    source: AgentHookSource,
    body: unknown,
    isReplay: boolean
  ): NormalizedLocalHook {
    if (source !== 'claude' || typeof body !== 'object' || body === null) {
      const event = normalizeHookPayload(this.state, source, body, this.env, {
        isReplay,
        admitOpenCodeTui: (identity) => {
          const disposition = this.paneGate.decide(identity.paneKey, {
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
      if (event?.hookEventName === 'SessionStart' && isOpenCodeSharedServerPost(source, body)) {
        this.openCodeSessionBinding.kick(source)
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
    const admitted: Pick<NormalizedLocalHook, 'claudeToolResult'> = {}
    const event = normalizeHookPayload(this.state, source, body, this.env, {
      isReplay,
      onClaudeToolResult: (result) => (admitted.claudeToolResult = result)
    })
    const transcriptPath = event?.providerSession?.transcriptPath
    if (transcriptPath) {
      // A wrapper's CLAUDE_CONFIG_DIR is only visible here; History scans it too (#23505).
      getClaudeObservedConfigDirs()?.observeTranscriptPath(transcriptPath)
    }
    const nextRunningTask = this.state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
    const nextActiveCron = this.state.claudeActiveSessionCronPaneKeys.has(paneKey)
    this.setClaudeBackgroundEvidence(paneKey, previousRunningTask, previousActiveCron)
    if (!event || event.paneKey !== paneKey) {
      return { event, ...admitted }
    }
    // Nested CLIs inherit pane keys; rejected status must not change the owner's background-work gate.
    return {
      event,
      ...admitted,
      onAccepted: () => this.setClaudeBackgroundEvidence(paneKey, nextRunningTask, nextActiveCron)
    }
  }

  /** Normalizes and applies one local hook; null when its pane refuses it. */
  protected ingestLocalHook(
    source: AgentHookSource,
    aliasedBody: unknown
  ): LocalHookAdmission | null {
    if (!this.localHooks.accepts(source, aliasedBody)) {
      return null
    }
    const normalized = this.normalizeLocalHookPayload(source, aliasedBody)
    if (source === 'muse' && !normalized.event) {
      this.transcriptPolls.rearmIgnoredMuseHook(aliasedBody)
    }
    const { disposition: statusDisposition, liftRestartTokenFence } = normalized.event
      ? this.paneGate.decideLocalHook(
          source,
          normalized.event,
          this.ownerChecks.readRootEvidence !== undefined
        )
      : { disposition: 'suppress' as const, liftRestartTokenFence: undefined }
    if (normalized.event && statusDisposition !== 'suppress') {
      const restartedAuthority =
        statusDisposition === 'restart' && source === 'omp'
          ? this.paneGate.restartRetired(normalized.event.paneKey)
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
      this.launchAuthority.observe(event)
      const enriched = this.applyLocalHookAndReply(
        source,
        aliasedBody,
        liftRestartTokenFence ? { ...event, liftRestartTokenFence } : event,
        normalized
      )
      if (enriched) {
        this.checkAgentPresenceAfterHook(event, enriched)
        this.transcriptPolls.schedule(source, aliasedBody, enriched)
        this.localHooks.notifyFirst(source, aliasedBody, enriched.paneKey)
      }
      return { event, toolCallOwner: normalized.claudeToolResult ?? event }
    }
    const result = normalized.event ? undefined : normalized.claudeToolResult
    return result && this.paneGate.decide(result.paneKey, { source, ...result }) === 'accept'
      ? { event: null, toolCallOwner: result }
      : null
  }

  // Spool records are durable replay evidence, not a live observation.
  protected ingestSpoolRecord(record: SpoolRecord, answerBy?: number): Promise<void> | void {
    if (!isAgentHookSource(record.source) || !this.localHooks.accepts(record.source, record)) {
      return
    }
    const token = this.token
    const statusHookGeneration = this.statusHookGeneration
    const apply = (prefetched?: PrefetchedHookScope) => {
      try {
        if (
          !this.statusHooksEnabled ||
          this.token !== token ||
          this.statusHookGeneration !== statusHookGeneration
        ) {
          throw new Error('Status hook spool replay interrupted')
        }
        const run = () => this.applySpoolHook(record, body)
        ;(prefetched?.run ?? ((fn: () => void) => fn()))(run)
      } finally {
        prefetched?.release()
      }
    }
    const source = record.source
    const body = this.paneKeyAliases.normalizeHookBody(buildSpoolHookBody(record))
    const pending = this.ownerChecks.check(source, body, answerBy)
    if (source === 'codex' || source === 'antigravity') {
      return Promise.resolve(pending)
        .then(() => this.hookTranscriptPrefetch.prefetchSpool(this.state, source, body))
        .then(apply)
    }
    return pending ? pending.then(() => apply()) : apply()
  }

  private applySpoolHook(record: SpoolRecord, body: unknown): void {
    if (!isAgentHookSource(record.source) || !this.localHooks.accepts(record.source, record)) {
      return
    }
    const normalized = this.normalizeLocalHookPayload(record.source, body, true)
    if (!normalized.event) {
      return
    }
    const exit = this.agentExitedAtByPaneKey.get(
      this.paneKeyAliases.resolve(normalized.event.paneKey)
    )
    // Whole-second spool timestamps prove pre-exit ownership only with a full second of separation.
    if (exit && record.receivedAt + 1000 <= exit.at) {
      return
    }
    const replay = { ...normalized.event, isReplay: true as const }
    const statusDisposition = this.paneGate.decide(replay.paneKey, {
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
    this.launchAuthority.observe(event)
    const row = this.applyReplayAndReply(record.source, body, event, normalized, record.receivedAt)
    // Replay defers children whose rollout path is unresolved; only the poll finds and reads them.
    if (row && record.source === 'codex') {
      this.transcriptPolls.requestAfterReplay(body, row)
    }
    if (event.payload.state !== 'done') {
      this.withdrawReplayObservation(this.paneKeyAliases.resolve(event.paneKey))
    }
  }
}
