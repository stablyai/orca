import { isAgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import {
  buildSpoolHookBody,
  type SpoolRecord
} from '#shared/agent-hook-listener/transport/agent-hook-spool'
import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import type { AgentExits } from '../exits/agent-exits'
import type { LaunchAuthority } from '../panes/launch-authority'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneStatusGate } from '../panes/pane-status-gate'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { RuntimeObservedPanes } from '../rows/runtime-observed-panes'
import type { HookServerRun } from '../transport/hook-server-run'
import type { HookTranscriptPolls } from '../turns/hook-transcript-polls'
import type { HookOwnerChecks } from './hook-owner-checks'
import type { HookTranscriptPrefetch, PrefetchedHookScope } from './hook-transcript-prefetch'
import type { LocalHookAdmission } from './local-hook-admission'
import type { LocalHookFollowUp } from './local-hook-follow-up'
import type { LocalHookNormalizer } from './local-hook-normalizer'

/** Replays hooks an agent spooled to disk while this server was away: durable evidence, not a live observation. */
export class SpoolHookReplay {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'state'>
      run: Pick<HookServerRun, 'fence'>
      aliases: Pick<PaneKeyAliases, 'resolve' | 'normalizeHookBody'>
      localHooks: Pick<LocalHookAdmission, 'accepts'>
      normalizer: Pick<LocalHookNormalizer, 'normalize'>
      ownerChecks: Pick<HookOwnerChecks, 'check'>
      transcriptPrefetch: Pick<HookTranscriptPrefetch, 'prefetchSpool'>
      exits: Pick<AgentExits, 'get'>
      paneGate: Pick<PaneStatusGate, 'decide'>
      observations: Pick<AgentStatusObservationSequencer, 'rebind'>
      launchAuthority: Pick<LaunchAuthority, 'observe'>
      followUp: Pick<LocalHookFollowUp, 'applyReplay'>
      transcriptPolls: Pick<HookTranscriptPolls, 'requestAfterReplay'>
      observedPanes: Pick<RuntimeObservedPanes, 'forget'>
    }
  ) {}

  /** `answerBy`: the one deadline a whole drain shares for its owner checks. */
  replay(record: SpoolRecord, answerBy?: number): Promise<void> | void {
    if (
      !isAgentHookSource(record.source) ||
      !this.parts.localHooks.accepts(record.source, record)
    ) {
      return
    }
    const current = this.parts.run.fence()
    const applyWhileCurrent = (prefetched?: PrefetchedHookScope) => {
      try {
        if (!current()) {
          throw new Error('Status hook spool replay interrupted')
        }
        const run = () => this.apply(record, body)
        ;(prefetched?.run ?? ((fn: () => void) => fn()))(run)
      } finally {
        prefetched?.release()
      }
    }
    const source = record.source
    const body = this.parts.aliases.normalizeHookBody(buildSpoolHookBody(record))
    const pending = this.parts.ownerChecks.check(source, body, answerBy)
    if (source === 'codex' || source === 'antigravity') {
      return Promise.resolve(pending)
        .then(() =>
          this.parts.transcriptPrefetch.prefetchSpool(this.parts.rows.state, source, body)
        )
        .then(applyWhileCurrent)
    }
    return pending ? pending.then(() => applyWhileCurrent()) : applyWhileCurrent()
  }

  private apply(record: SpoolRecord, body: unknown): void {
    if (
      !isAgentHookSource(record.source) ||
      !this.parts.localHooks.accepts(record.source, record)
    ) {
      return
    }
    const normalized = this.parts.normalizer.normalize(record.source, body, true)
    if (!normalized.event) {
      return
    }
    const exit = this.parts.exits.get(this.parts.aliases.resolve(normalized.event.paneKey))
    // Whole-second spool timestamps prove pre-exit ownership only with a full second of separation.
    if (exit && record.receivedAt + 1000 <= exit.at) {
      return
    }
    const replay = { ...normalized.event, isReplay: true as const }
    const statusDisposition = this.parts.paneGate.decide(replay.paneKey, {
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
      this.parts.observations.rebind(event.paneKey)
    }
    this.parts.launchAuthority.observe(event)
    const row = this.parts.followUp.applyReplay(
      record.source,
      body,
      event,
      normalized,
      record.receivedAt
    )
    // Replay defers children whose rollout path is unresolved; only the poll finds and reads them.
    if (row && record.source === 'codex') {
      this.parts.transcriptPolls.requestAfterReplay(body, row)
    }
    if (event.payload.state !== 'done') {
      this.parts.observedPanes.forget(this.parts.aliases.resolve(event.paneKey))
    }
  }
}
