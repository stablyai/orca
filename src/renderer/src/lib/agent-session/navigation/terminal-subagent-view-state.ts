import { useCallback, useSyncExternalStore } from 'react'
import {
  deriveOmpSubagentTranscriptPath,
  encodeSubagentTranscriptSessionId,
  isPiFamilySubagentTranscriptAgent,
  normalizeSubagentTranscriptPath,
  type PiFamilySubagentTranscriptAgent
} from '../../../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { childName } from '../../../../../shared/agent-status/presentation/agent-child-row-name'
import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../../../shared/native-chat/native-chat-types'

export type RetainedTerminalSubagent = NativeChatSubagentEntry & {
  startedAt: number
  transcriptPath?: string
}

export type TerminalSubagentViewState = {
  paneKey: string
  agentId: string
  parentSessionId: string
  parentAgentType: PiFamilySubagentTranscriptAgent
  parentTranscriptPath?: string
  knownById: ReadonlyMap<string, RetainedTerminalSubagent>
}

export type TerminalSubagentParentSlice = Pick<
  AgentStatusEntry,
  'agentType' | 'structuredHostOwned' | 'providerSession' | 'subagents' | 'children'
>

export type TerminalSubagentRowSlice = Pick<
  AgentChildRowModel,
  | 'id'
  | 'providerId'
  | 'name'
  | 'agentType'
  | 'firstObservedAt'
  | 'settled'
  | 'settledAt'
  | 'displayState'
  | 'transcriptPath'
>

const viewsByPaneKey = new Map<string, TerminalSubagentViewState>()
const listeners = new Set<() => void>()

const publish = (): void => listeners.forEach((listener) => listener())

function liveState(state: string): NativeChatSubagentState {
  return state === 'idle' || state === 'unverifiable' ? state : 'working'
}

function settledRowState(state: TerminalSubagentRowSlice['displayState']): NativeChatSubagentState {
  return state === 'failed'
    ? 'failed'
    : state === 'interrupted'
      ? 'stopped'
      : state === 'idle'
        ? 'idle'
        : 'completed'
}

function liveSubagentsFromParent(
  parent: Pick<AgentStatusEntry, 'subagents' | 'children'>
): Map<string, RetainedTerminalSubagent> {
  const live = new Map<string, RetainedTerminalSubagent>()
  for (const s of parent.subagents ?? []) {
    live.set(s.id, {
      id: s.id,
      label: childName({ ...s, kind: 'agent' }).name || s.id,
      agentType: s.agentType,
      startedAt: s.startedAt,
      transcriptPath: normalizeSubagentTranscriptPath(s.transcriptPath),
      state: liveState(s.state)
    })
  }
  for (const c of parent.children ?? []) {
    const id = (c.providerId ?? c.id).trim()
    if (c.kind === 'agent' && c.membership === 'live' && id && !live.has(id)) {
      live.set(id, {
        id,
        label: childName({ ...c, id }).name || id,
        agentType: c.agentType,
        startedAt: c.firstObservedAt,
        state: liveState(c.state)
      })
    }
  }
  return live
}

function mergeKnownSubagents(
  previous: ReadonlyMap<string, RetainedTerminalSubagent>,
  liveById: ReadonlyMap<string, RetainedTerminalSubagent>,
  now: number
): Map<string, RetainedTerminalSubagent> {
  const next = new Map<string, RetainedTerminalSubagent>()
  for (const [id, existing] of previous) {
    const live = liveById.get(id)
    // Retain finished subagents with settledAt so open views stay open when parent.subagents drops them.
    next.set(
      id,
      live
        ? {
            id,
            label: live.label || existing.label,
            agentType: live.agentType ?? existing.agentType,
            startedAt: live.startedAt || existing.startedAt,
            transcriptPath: live.transcriptPath ?? existing.transcriptPath,
            state: live.state
          }
        : existing.settledAt === undefined
          ? { ...existing, state: 'completed', settledAt: now }
          : existing
    )
  }
  for (const [id, live] of liveById) {
    if (!next.has(id)) {
      next.set(id, live)
    }
  }
  return next
}

function commitView(paneKey: string, next: TerminalSubagentViewState): void {
  const prev = viewsByPaneKey.get(paneKey)
  const unchanged =
    prev !== undefined &&
    prev.agentId === next.agentId &&
    prev.parentSessionId === next.parentSessionId &&
    prev.parentAgentType === next.parentAgentType &&
    prev.parentTranscriptPath === next.parentTranscriptPath &&
    prev.knownById.size === next.knownById.size &&
    Array.from(prev.knownById).every(([id, x]) => {
      const y = next.knownById.get(id)
      return (
        y !== undefined &&
        x.label === y.label &&
        x.agentType === y.agentType &&
        x.startedAt === y.startedAt &&
        x.settledAt === y.settledAt &&
        x.transcriptPath === y.transcriptPath &&
        x.state === y.state
      )
    })
  if (!unchanged) {
    viewsByPaneKey.set(paneKey, next)
    publish()
  }
}

export function resolveTerminalSubagentTranscriptTarget(entry: {
  parentAgentType: PiFamilySubagentTranscriptAgent
  parentSessionId: string
  parentTranscriptPath?: string
  agentId: string
  childTranscriptPath?: string
}): { sessionId: string; transcriptPath?: string } {
  const transcriptPath =
    normalizeSubagentTranscriptPath(entry.childTranscriptPath) ??
    (entry.parentAgentType === 'omp'
      ? deriveOmpSubagentTranscriptPath(entry.parentTranscriptPath, entry.agentId)
      : undefined)
  return {
    sessionId: encodeSubagentTranscriptSessionId(entry.parentSessionId, entry.agentId),
    ...(transcriptPath !== undefined ? { transcriptPath } : {})
  }
}

export function openTerminalSubagentFromRow(
  paneKey: string,
  parent: TerminalSubagentParentSlice,
  childRow: TerminalSubagentRowSlice
): boolean {
  const parentSessionId = parent.providerSession?.id?.trim()
  const agentId = (childRow.providerId ?? childRow.id).trim()
  if (
    parent.structuredHostOwned ||
    !isPiFamilySubagentTranscriptAgent(parent.agentType) ||
    !parentSessionId ||
    !agentId
  ) {
    return false
  }
  const now = Date.now()
  const existing = viewsByPaneKey.get(paneKey)
  const sameParent =
    existing?.parentSessionId === parentSessionId && existing.parentAgentType === parent.agentType
  const liveById = liveSubagentsFromParent(parent)
  const knownById = mergeKnownSubagents(
    sameParent ? existing.knownById : new Map<string, RetainedTerminalSubagent>(),
    liveById,
    now
  )
  const prior = knownById.get(agentId)
  const isLive = liveById.has(agentId)
  const settled = !isLive || childRow.settled
  knownById.set(agentId, {
    id: agentId,
    label: childRow.name.trim() || prior?.label || agentId,
    agentType: childRow.agentType ?? prior?.agentType,
    startedAt: prior?.startedAt ?? childRow.firstObservedAt,
    settledAt: settled ? (prior?.settledAt ?? childRow.settledAt ?? now) : undefined,
    transcriptPath:
      normalizeSubagentTranscriptPath(childRow.transcriptPath) ?? prior?.transcriptPath,
    state:
      isLive && prior
        ? prior.state
        : settled
          ? settledRowState(childRow.displayState)
          : liveState(childRow.displayState)
  })
  commitView(paneKey, {
    paneKey,
    agentId,
    parentSessionId,
    parentAgentType: parent.agentType,
    parentTranscriptPath: normalizeSubagentTranscriptPath(
      parent.providerSession?.transcriptPath ??
        (sameParent ? existing?.parentTranscriptPath : undefined)
    ),
    knownById
  })
  return true
}

export function closeTerminalSubagentView(paneKey: string): void {
  if (viewsByPaneKey.delete(paneKey)) {
    publish()
  }
}

export function selectTerminalSubagentView(paneKey: string, agentId: string | null): void {
  if (agentId === null) {
    closeTerminalSubagentView(paneKey)
    return
  }
  const current = viewsByPaneKey.get(paneKey)
  if (current && current.agentId !== agentId && current.knownById.has(agentId)) {
    viewsByPaneKey.set(paneKey, { ...current, agentId })
    publish()
  }
}

export function reconcileTerminalSubagentViewWithParent(
  paneKey: string,
  liveParent: TerminalSubagentParentSlice | null | undefined
): void {
  const current = viewsByPaneKey.get(paneKey)
  if (!current) {
    return
  }
  if (
    !liveParent ||
    liveParent.structuredHostOwned ||
    !isPiFamilySubagentTranscriptAgent(liveParent.agentType) ||
    liveParent.providerSession?.id?.trim() !== current.parentSessionId
  ) {
    closeTerminalSubagentView(paneKey)
    return
  }
  commitView(paneKey, {
    paneKey,
    agentId: current.agentId,
    parentSessionId: current.parentSessionId,
    parentAgentType: liveParent.agentType,
    parentTranscriptPath: normalizeSubagentTranscriptPath(
      liveParent.providerSession?.transcriptPath ?? current.parentTranscriptPath
    ),
    knownById: mergeKnownSubagents(
      current.knownById,
      liveSubagentsFromParent(liveParent),
      Date.now()
    )
  })
}

export function buildTerminalSubagentHeaderEntries(
  view: TerminalSubagentViewState,
  unnamedLabel: string
): ReadonlyMap<string, NativeChatSubagentEntry> {
  const entries = new Map<string, NativeChatSubagentEntry>()
  for (const [id, item] of view.knownById) {
    entries.set(id, {
      id,
      label: item.label.trim() || unnamedLabel,
      state: item.state,
      startedAt: item.startedAt,
      ...(item.settledAt !== undefined ? { settledAt: item.settledAt } : {}),
      ...(item.agentType !== undefined ? { agentType: item.agentType } : {})
    })
  }
  return entries
}

export const subscribeTerminalSubagentViews = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const readTerminalSubagentView = (paneKey: string): TerminalSubagentViewState | null =>
  viewsByPaneKey.get(paneKey) ?? null

export function useTerminalSubagentView(paneKey: string): TerminalSubagentViewState | null {
  const read = useCallback(() => readTerminalSubagentView(paneKey), [paneKey])
  return useSyncExternalStore(subscribeTerminalSubagentViews, read, read)
}
