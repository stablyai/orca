import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPresenceChecks } from '../exits/agent-presence-checks'
import type { LaunchAuthority } from '../panes/launch-authority'
import type { PaneStatusGate } from '../panes/pane-status-gate'
import type { HookTranscriptPolls } from '../turns/hook-transcript-polls'
import type { HookOwnerChecks } from './hook-owner-checks'
import type { LocalHookAdmission } from './local-hook-admission'
import type { LocalHookFollowUp } from './local-hook-follow-up'
import type { LocalHookNormalizer } from './local-hook-normalizer'
import type { NormalizedLocalHook } from './normalized-local-hook'

/** Takes a live hook from an agent on this host into its pane's status. */
export class LocalHookIngest {
  constructor(
    private readonly parts: {
      localHooks: Pick<LocalHookAdmission, 'accepts' | 'notifyFirst'>
      normalizer: Pick<LocalHookNormalizer, 'normalize'>
      paneGate: Pick<PaneStatusGate, 'decideLocalHook' | 'restartRetired'>
      ownerChecks: Pick<HookOwnerChecks, 'readsRootEvidence'>
      observations: Pick<AgentStatusObservationSequencer, 'rebind'>
      launchAuthority: Pick<LaunchAuthority, 'observe'>
      followUp: Pick<LocalHookFollowUp, 'applyLive'>
      presence: Pick<AgentPresenceChecks, 'checkAfterHook'>
      transcriptPolls: Pick<HookTranscriptPolls, 'schedule' | 'rearmIgnoredMuseHook'>
    }
  ) {}

  /** Normalizes and applies one local hook; returns the row that owns its tool call, if any. */
  ingest(
    source: AgentHookSource,
    aliasedBody: unknown,
    agentTypeOverride?: string
  ): NormalizedLocalHook['event'] {
    if (!this.parts.localHooks.accepts(source, aliasedBody)) {
      return null
    }
    const rawNormalized = this.parts.normalizer.normalize(source, aliasedBody)
    const normalized =
      rawNormalized.event && agentTypeOverride
        ? {
            ...rawNormalized,
            event: {
              ...rawNormalized.event,
              payload: { ...rawNormalized.event.payload, agentType: agentTypeOverride }
            }
          }
        : rawNormalized
    if (source === 'muse' && !normalized.event) {
      this.parts.transcriptPolls.rearmIgnoredMuseHook(aliasedBody)
    }
    const { disposition: statusDisposition, liftRestartTokenFence } = normalized.event
      ? this.parts.paneGate.decideLocalHook(
          source,
          normalized.event,
          this.parts.ownerChecks.readsRootEvidence
        )
      : { disposition: 'suppress' as const, liftRestartTokenFence: undefined }
    if (normalized.event && statusDisposition !== 'suppress') {
      const restartedAuthority =
        statusDisposition === 'restart' && source === 'omp'
          ? this.parts.paneGate.restartRetired(normalized.event.paneKey)
          : undefined
      const event = restartedAuthority
        ? {
            ...normalized.event,
            ...restartedAuthority,
            tabId: parsePaneKey(restartedAuthority.paneKey)?.tabId
          }
        : normalized.event
      if (statusDisposition === 'restart') {
        // A new session must not inherit the retired one's observation order.
        this.parts.observations.rebind(event.paneKey)
      } else {
        this.parts.launchAuthority.observe(event)
      }
      const enriched = this.parts.followUp.applyLive(
        source,
        aliasedBody,
        liftRestartTokenFence ? { ...event, liftRestartTokenFence } : event,
        normalized
      )
      if (enriched) {
        this.parts.presence.checkAfterHook(event, enriched)
        this.parts.transcriptPolls.schedule(source, aliasedBody, enriched)
        this.parts.localHooks.notifyFirst(source, aliasedBody, enriched.paneKey)
      }
      return event
    }
    return null
  }
}
