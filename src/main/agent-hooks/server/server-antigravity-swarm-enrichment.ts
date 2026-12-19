// Enriches Antigravity terminal hook status rows with coordinator model and active Swarm worker
// children from `antigravitySwarmStore` on the execution host.

import {
  AGENT_MODEL_MAX_LENGTH,
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH,
  normalizeOptionalField
} from '../../../shared/agent-status/contracts/agent-status-field-normalization'
import {
  agentSubagentsEqual,
  type AgentSubagentSnapshot
} from '../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import {
  antigravityRosterToSnapshots,
  normalizeAntigravitySubagentId
} from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-subagent-roster'
import { readFirstString } from '../../../shared/agent-hook-listener/interactive-tool'
import type {
  SwarmMember,
  SwarmSnapshot
} from '../../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  getPrefetchedAntigravitySwarmScope,
  readHookPayloadObject,
  readObjectRecord
} from './server-antigravity-swarm-prefetch'

export {
  extractAntigravityAppDataDir,
  prefetchAntigravitySwarmForHook,
  readSwarmSnapshotForConversation,
  withPrefetchedAntigravitySwarmSnapshot,
  type AntigravitySwarmHookPrefetchOptions
} from './server-antigravity-swarm-prefetch'

function isCoordinatorMember(member: SwarmMember, coordinatorConvId: string): boolean {
  return (
    member.role === 'coordinator' ||
    member.name === 'coordinator' ||
    (member.conversationId !== '' && member.conversationId === coordinatorConvId)
  )
}

function memberActivityDetail(member: SwarmMember): string | undefined {
  const activity = member.activity.trim()
  if (activity.length > 0) {
    return normalizeOptionalField(activity, AGENT_TYPE_MAX_LENGTH)
  }
  const role = member.role.trim()
  return role.length > 0 && role !== 'default'
    ? normalizeOptionalField(role, AGENT_TYPE_MAX_LENGTH)
    : undefined
}

/** Projects active Swarm workers to `AgentSubagentSnapshot[]`, hiding sleeping/stopped/killed workers. */
export function buildSwarmSubagentSnapshots(
  snapshot: SwarmSnapshot,
  coordinatorConvId: string,
  existingSubagents: readonly AgentSubagentSnapshot[] | undefined,
  now: number
): AgentSubagentSnapshot[] | undefined {
  const existingById = new Map<string, AgentSubagentSnapshot>()
  for (const entry of existingSubagents ?? []) {
    existingById.set(entry.id, entry)
  }

  const knownSwarmMemberIds = new Set<string>()
  const snapshots: AgentSubagentSnapshot[] = []

  for (const member of snapshot.members) {
    const normalizedId = normalizeAntigravitySubagentId(member.conversationId || member.name)
    if (normalizedId) {
      knownSwarmMemberIds.add(normalizedId)
    }
    const normalizedNameId = normalizeAntigravitySubagentId(member.name)
    if (normalizedNameId) {
      knownSwarmMemberIds.add(normalizedNameId)
    }
    if (
      !normalizedId ||
      isCoordinatorMember(member, coordinatorConvId) ||
      member.roleWorker ||
      member.narrator ||
      member.killed ||
      member.status === 'killed' ||
      member.status === 'stopped'
    ) {
      continue
    }
    // Sleeping (`waiting` on swarm_wait) workers stay hidden unless they require approval.
    if (member.status === 'waiting' && member.approvalPending !== true) {
      continue
    }
    const existing = existingById.get(normalizedId)
    const description = normalizeOptionalField(member.name, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
    const model = normalizeOptionalField(member.model, AGENT_MODEL_MAX_LENGTH)
    const agentType = memberActivityDetail(member)
    const startedAt =
      existing && existing.startedAt > 0
        ? existing.startedAt
        : member.transcriptMtime > 0
          ? member.transcriptMtime
          : now
    snapshots.push({
      id: normalizedId,
      ...(description ? { description } : {}),
      ...(agentType ? { agentType } : {}),
      ...(model ? { model } : {}),
      state: member.approvalPending ? 'waiting' : 'working',
      startedAt
    })
  }

  // Keep any non-swarm hook-tracked subagents (e.g. `invoke_subagent`) alongside active Swarm workers.
  for (const existing of existingSubagents ?? []) {
    if (!knownSwarmMemberIds.has(existing.id)) {
      snapshots.push(existing)
    }
  }

  if (snapshots.length === 0) {
    return undefined
  }
  snapshots.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return snapshots
}

/**
 * Enriches an Antigravity hook event with coordinator model and active Swarm worker snapshots.
 * Strictly non-blocking: returns the original event unchanged if no swarm exists or on error.
 */
export function enrichAntigravitySwarmHookEvent(
  event: AgentHookEventPayload,
  body?: unknown,
  options: { snapshot?: SwarmSnapshot | null; now?: number } = {}
): AgentHookEventPayload {
  if (event.payload.agentType !== 'antigravity') {
    return event
  }
  const hookPayload = readHookPayloadObject(body)
  const conversationId =
    event.providerSession?.id ??
    (hookPayload ? readFirstString(hookPayload, ['conversationId', 'conversation_id']) : undefined)
  if (!conversationId) {
    return event
  }
  try {
    const scope = getPrefetchedAntigravitySwarmScope()
    const snapshot =
      options.snapshot !== undefined ? options.snapshot : scope.active ? scope.snapshot : null
    if (!snapshot) {
      return event
    }
    // Reject snapshots belonging to a different root conversation (e.g. pane switch A -> B).
    const snapshotMatchesConversation =
      snapshot.id === conversationId ||
      snapshot.members.some((m) => m.conversationId === conversationId)
    if (!snapshotMatchesConversation) {
      return event
    }
    const now = options.now ?? Date.now()
    const coordinator = snapshot.members.find((m) => isCoordinatorMember(m, conversationId))
    const enrichedModel =
      event.payload.model ?? normalizeOptionalField(coordinator?.model, AGENT_MODEL_MAX_LENGTH)
    const enrichedSubagents =
      event.payload.state === 'done'
        ? undefined
        : buildSwarmSubagentSnapshots(snapshot, conversationId, event.payload.subagents, now)

    const modelChanged = enrichedModel !== event.payload.model
    const subagentsChanged = !agentSubagentsEqual(event.payload.subagents, enrichedSubagents)
    if (!modelChanged && !subagentsChanged) {
      return event
    }
    return {
      ...event,
      payload: {
        ...event.payload,
        ...(enrichedModel !== undefined ? { model: enrichedModel } : {}),
        subagents: enrichedSubagents
      }
    }
  } catch {
    return event
  }
}

/**
 * When a child hook arrives while an Antigravity coordinator is active (e.g. parked on `swarm_wait`),
 * refreshes the parent row's `subagents`/`model` only if they changed. Never resurrects `done` rows.
 */
export function buildAntigravityChildRefreshEvent(
  state: HookListenerState,
  body: unknown,
  options: { snapshot?: SwarmSnapshot | null; now?: number } = {}
): AgentHookEventPayload | null {
  const root = readObjectRecord(body)
  const rawPaneKey = root?.paneKey
  const paneKey = typeof rawPaneKey === 'string' ? rawPaneKey.trim() : ''
  if (!paneKey) {
    return null
  }
  const previous = state.lastStatusByPaneKey.get(paneKey)
  if (
    !previous ||
    previous.payload.agentType !== 'antigravity' ||
    previous.payload.state === 'done'
  ) {
    return null
  }
  const work = state.antigravityChildWorkByPaneKey.get(paneKey)
  const rosterSnapshots = antigravityRosterToSnapshots(work?.subagentRoster)
  const baseEvent: AgentHookEventPayload = {
    paneKey: previous.paneKey,
    source: 'antigravity',
    ...(previous.agentPresence ? { agentPresence: previous.agentPresence } : {}),
    ...(previous.launchToken ? { launchToken: previous.launchToken } : {}),
    ...(previous.tabId ? { tabId: previous.tabId } : {}),
    ...(previous.worktreeId ? { worktreeId: previous.worktreeId } : {}),
    connectionId: previous.connectionId,
    ...(previous.providerSession ? { providerSession: previous.providerSession } : {}),
    ...(previous.terminalHandle ? { terminalHandle: previous.terminalHandle } : {}),
    payload: {
      ...previous.payload,
      subagents: rosterSnapshots
    }
  }
  const enriched = enrichAntigravitySwarmHookEvent(baseEvent, body, options)
  if (
    enriched.payload.model === previous.payload.model &&
    agentSubagentsEqual(enriched.payload.subagents, previous.payload.subagents)
  ) {
    return null
  }
  return enriched
}

/** Applies Antigravity Swarm enrichment to a normalized hook or live child refresh. */
export function resolveAntigravitySwarmHookEvent(
  state: HookListenerState,
  source: string,
  normalizedEvent: AgentHookEventPayload | null,
  body: unknown,
  isReplay: boolean
): AgentHookEventPayload | null {
  if (source !== 'antigravity') {
    return normalizedEvent
  }
  if (normalizedEvent) {
    return enrichAntigravitySwarmHookEvent(normalizedEvent, body)
  }
  return !isReplay ? buildAntigravityChildRefreshEvent(state, body) : null
}
