import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import { getAgentResumeArgv } from '../../../../shared/agent-launch/startup/agent-resume-argv'
import { isResumableTuiAgent } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { sameOpenCodeStatusAgent } from '../../../../shared/agent-status/identity/agent-status-identity'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'
import {
  matchesHookStatusClear,
  resumeStatusFromHookRow,
  type TrackedHookStatus
} from '../stop/hook-status-resume-records'
import type { AgentStatusClearIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'

type HookAgentType = EnrichedAgentHookEventPayload['payload']['agentType']

export type PendingPaneEvent =
  | { kind: 'status'; enriched: EnrichedAgentHookEventPayload }
  | { kind: 'forget'; clear: AgentStatusClearIpcPayload }

export type PendingPaneBuffer = {
  events: PendingPaneEvent[]
  /** Minimal (<=3) evicted status sequence preserving durable write/clear/sleep-demotion semantics. */
  evictedDurableEvents: EnrichedAgentHookEventPayload[]
  evictedDurableCleared?: boolean
  evictedLastResumable?: EnrichedAgentHookEventPayload
  evictedLaunchClearEvent?: EnrichedAgentHookEventPayload
}

export function canCoalesceStatus(
  previous: EnrichedAgentHookEventPayload,
  next: EnrichedAgentHookEventPayload
): boolean {
  if (
    previous.launchToken !== next.launchToken ||
    Boolean(previous.paneSleep) !== Boolean(next.paneSleep) ||
    previous.providerSessionOnly !== next.providerSessionOnly ||
    previous.structuredHost !== next.structuredHost ||
    previous.payload.agentType !== next.payload.agentType ||
    previous.payload.state !== next.payload.state ||
    previous.payload.sessionBoundary !== next.payload.sessionBoundary ||
    previous.executionHost !== next.executionHost ||
    previous.connectionId !== next.connectionId ||
    (Boolean(previous.agentPresence?.process) && !next.agentPresence?.process)
  ) {
    return false
  }
  if (!next.providerSession) {
    return !previous.providerSession
  }
  return agentProviderSessionsEqual(
    next.payload.agentType,
    previous.providerSession,
    next.providerSession
  )
}

export function isUnconditionalPaneClear(clear: AgentStatusClearIpcPayload): boolean {
  return 'paneKey' in clear && !clear.refusedResume
}

function toTrackedHookStatus(
  enriched: EnrichedAgentHookEventPayload,
  previous: TrackedHookStatus | undefined
): TrackedHookStatus | null {
  const status = resumeStatusFromHookRow(toAgentStatusIpcPayload(enriched), previous)
  return status ? { ...status, stateStartedAt: enriched.stateStartedAt } : null
}

function sameDurableAgent(left: HookAgentType, right: HookAgentType): boolean {
  if (left === undefined || right === undefined) {
    return false
  }
  return left === right || sameOpenCodeStatusAgent(left, right)
}

function sameSessionIdentity(
  left: EnrichedAgentHookEventPayload,
  right: EnrichedAgentHookEventPayload
): boolean {
  return Boolean(
    left.providerSession &&
    right.providerSession &&
    left.payload.agentType === right.payload.agentType &&
    agentProviderSessionsEqual(right.payload.agentType, left.providerSession, right.providerSession)
  )
}

function producesLiveRecord(event: EnrichedAgentHookEventPayload): boolean {
  const agent = event.payload.agentType
  return Boolean(
    event.providerSession &&
    event.executionHost !== 'shared' &&
    isResumableTuiAgent(agent) &&
    getAgentResumeArgv(agent, event.providerSession)
  )
}

function isUnconditionalDurableClear(event: EnrichedAgentHookEventPayload): boolean {
  return (
    !event.providerSession &&
    (event.payload.state !== 'done' || event.payload.sessionBoundary === true)
  )
}

function isSessionBearingClear(event: EnrichedAgentHookEventPayload): boolean {
  return Boolean(event.providerSession) && !producesLiveRecord(event)
}

function isPlainDone(event: EnrichedAgentHookEventPayload): boolean {
  return (
    !event.providerSession &&
    event.payload.state === 'done' &&
    event.payload.sessionBoundary !== true
  )
}

function recordEvictedDurableEvent(
  buffer: PendingPaneBuffer,
  effective: EnrichedAgentHookEventPayload
): void {
  const existing = buffer.evictedDurableEvents
  if (isUnconditionalDurableClear(effective)) {
    buffer.evictedDurableEvents = [effective]
    buffer.evictedDurableCleared = false
    return
  }
  if (isSessionBearingClear(effective)) {
    if (existing.length === 1 && isUnconditionalDurableClear(existing[0])) {
      return
    }
    const last = existing.at(-1)
    if (existing.length >= 2 && last && !producesLiveRecord(last)) {
      return
    }
    if (
      existing.length === 0 ||
      (existing.length === 1 &&
        ((isSessionBearingClear(existing[0]) && sameSessionIdentity(existing[0], effective)) ||
          (isPlainDone(existing[0]) &&
            sameDurableAgent(existing[0].payload.agentType, effective.payload.agentType))))
    ) {
      buffer.evictedDurableEvents = [effective]
    } else {
      const demoter = last && !sameSessionIdentity(last, effective) ? [last] : existing.slice(0, 1)
      buffer.evictedDurableEvents = [...demoter, effective]
    }
    buffer.evictedDurableCleared = false
    return
  }
  if (producesLiveRecord(effective)) {
    const last = existing.at(-1)
    const priorPrefix = last && producesLiveRecord(last) ? existing.slice(0, -1) : existing
    if (
      (priorPrefix.length === 0 &&
        (existing.length === 0 ||
          (existing.length === 1 &&
            producesLiveRecord(existing[0]) &&
            sameSessionIdentity(existing[0], effective) &&
            (!effective.paneSleep || Boolean(existing[0].paneSleep)) &&
            (existing[0].payload.state === 'done' || effective.payload.state !== 'done')))) ||
      (existing.length === 1 &&
        isPlainDone(existing[0]) &&
        sameDurableAgent(existing[0].payload.agentType, effective.payload.agentType))
    ) {
      buffer.evictedDurableEvents = [effective]
    } else if (
      priorPrefix.length === 1 &&
      ((producesLiveRecord(priorPrefix[0]) && sameSessionIdentity(priorPrefix[0], effective)) ||
        (isPlainDone(priorPrefix[0]) &&
          sameDurableAgent(priorPrefix[0].payload.agentType, effective.payload.agentType))) &&
      last &&
      !sameSessionIdentity(last, effective)
    ) {
      buffer.evictedDurableEvents = [last, effective]
    } else if (
      priorPrefix.length === 1 &&
      producesLiveRecord(priorPrefix[0]) &&
      sameSessionIdentity(priorPrefix[0], effective) &&
      effective.payload.state !== 'done'
    ) {
      buffer.evictedDurableEvents = [effective]
    } else {
      // Retain any clearing/demoting prefix so prior worktree-sleep snapshots are replaced, not preserved.
      buffer.evictedDurableEvents = [
        ...(priorPrefix.length > 0 ? priorPrefix : existing),
        effective
      ]
    }
    buffer.evictedDurableCleared = false
    return
  }
  if (existing.length === 0) {
    buffer.evictedDurableEvents = [effective]
    buffer.evictedDurableCleared = false
    return
  }
  const last = existing.at(-1)
  if (last && producesLiveRecord(last)) {
    if (!sameDurableAgent(last.payload.agentType, effective.payload.agentType)) {
      buffer.evictedDurableEvents = [last, effective]
      buffer.evictedDurableCleared = false
    }
    return
  }
  if (
    existing.length === 1 &&
    !isUnconditionalDurableClear(existing[0]) &&
    !sameDurableAgent(existing[0].payload.agentType, effective.payload.agentType)
  ) {
    buffer.evictedDurableEvents = [existing[0], effective]
    buffer.evictedDurableCleared = false
  }
}

export function shiftOldestEvent(buffer: PendingPaneBuffer): void {
  const removed = buffer.events.shift()
  if (!removed) {
    return
  }
  const previous = buffer.evictedLastResumable
    ? (toTrackedHookStatus(buffer.evictedLastResumable, undefined) ?? undefined)
    : undefined
  if (removed.kind === 'forget') {
    if (previous && matchesHookStatusClear(previous, removed.clear)) {
      buffer.evictedLastResumable = undefined
      if (buffer.evictedDurableEvents.length > 0) {
        buffer.evictedDurableCleared = true
      }
    }
    return
  }
  if (
    removed.enriched.connectionId === null &&
    !removed.enriched.structuredHost &&
    removed.enriched.agentPresence?.process
  ) {
    buffer.evictedLaunchClearEvent = removed.enriched
  }
  const nextResume = toTrackedHookStatus(removed.enriched, previous)
  if (!nextResume) {
    return
  }
  const effective: EnrichedAgentHookEventPayload = {
    ...removed.enriched,
    providerSession: nextResume.providerSession,
    launchToken: nextResume.launchToken,
    ...(nextResume.executionHost === 'shared' ? { executionHost: 'shared' as const } : {})
  }
  recordEvictedDurableEvent(buffer, effective)
  buffer.evictedLastResumable = effective
}

export function activeResumableConnectionId(buffer: PendingPaneBuffer): string | null | undefined {
  let current = buffer.evictedLastResumable
    ? (toTrackedHookStatus(buffer.evictedLastResumable, undefined) ?? undefined)
    : undefined
  for (const event of buffer.events) {
    if (event.kind === 'forget') {
      if (current && matchesHookStatusClear(current, event.clear)) {
        current = undefined
      }
      continue
    }
    const next = toTrackedHookStatus(event.enriched, current)
    if (next) {
      current = next
    }
  }
  return current?.connectionId
}
