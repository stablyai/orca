// Spool records are durable replay evidence, not a live observation: they restate a hook
// the previous server generation already admitted, so replay admission rules apply.

import { isAgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { NormalizedLocalHook, EnrichedAgentHookEventPayload } from './server-types'
import type { SpoolRecord } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'

/** Server-side callbacks the extracted spool applier needs; the ingest class binds them to `this`. */
export type SpoolHookApplyHost = {
  state: HookListenerState
  acceptsHook(source: AgentHookSource, body: unknown): boolean
  normalizeLocalHookPayload(
    source: AgentHookSource,
    body: unknown,
    isReplay: boolean
  ): NormalizedLocalHook
  resolvePaneKeyAlias(paneKey: string): string
  agentExitedAtByPaneKey: ReadonlyMap<string, { at: number }>
  getAgentStatusDisposition(
    paneKey: string,
    identity: Record<string, unknown>
  ): 'accept' | 'restart' | 'suppress'
  observations: { rebind(paneKey: string): void }
  recordCurrentAuthorityObservation(event: AgentHookEventPayload): void
  applyReplayAndReply(
    source: AgentHookSource,
    body: unknown,
    event: AgentHookEventPayload,
    normalized: NormalizedLocalHook,
    receivedAt: number
  ): EnrichedAgentHookEventPayload | undefined
  requestReplayTranscriptPoll(body: unknown, row: EnrichedAgentHookEventPayload): void
  withdrawReplayObservation(paneKey: string): void
}

export function applySpoolHook(host: SpoolHookApplyHost, record: SpoolRecord, body: unknown): void {
  if (!isAgentHookSource(record.source) || !host.acceptsHook(record.source, record)) {
    return
  }
  const normalized = host.normalizeLocalHookPayload(record.source, body, true)
  if (!normalized.event) {
    return
  }
  const exit = host.agentExitedAtByPaneKey.get(host.resolvePaneKeyAlias(normalized.event.paneKey))
  // Whole-second spool timestamps prove pre-exit ownership only with a full second of separation.
  if (exit && record.receivedAt + 1000 <= exit.at) {
    return
  }
  const replay = { ...normalized.event, isReplay: true as const }
  const statusDisposition = host.getAgentStatusDisposition(replay.paneKey, {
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
    host.observations.rebind(event.paneKey)
  }
  host.recordCurrentAuthorityObservation(event)
  const row = host.applyReplayAndReply(record.source, body, event, normalized, record.receivedAt)
  // Replay defers children whose rollout path is unresolved; only the poll finds and reads them.
  if (row && record.source === 'codex') {
    host.requestReplayTranscriptPoll(body, row)
  }
  if (event.payload.state !== 'done') {
    host.withdrawReplayObservation(host.resolvePaneKeyAlias(event.paneKey))
  }
}
