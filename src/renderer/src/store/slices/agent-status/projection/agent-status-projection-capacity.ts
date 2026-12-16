import type { AppState } from '../../../types'
import { onScreenWorkspaceIds } from '@/lib/workspace/grid-view/grid-view-core-store'
import type { KeyedDeadlines } from '../../../../../../shared/collections/keyed-deadlines'
import {
  classifyEvictionCandidate,
  classifyPaneKeyLiveness
} from '../live-status/agent-status-capacity-eviction'
import { getTabIdFromPaneKey } from '../pane-authority/agent-status-pane-key-tab-binding'
import type { Candidate } from './agent-status-projection-types'
import type { AgentStatusProjectionState } from './agent-status-projection-state'

export type EvictionCandidateHeaps = {
  dead: KeyedDeadlines
  fresh: KeyedDeadlines
  liveStale: KeyedDeadlines
  liveDone: KeyedDeadlines
  expiries: KeyedDeadlines
}

export function placeEvictionCandidate(
  heaps: EvictionCandidateHeaps,
  key: string,
  candidate: Candidate | null,
  now: number
): void {
  heaps.dead.delete(key)
  heaps.fresh.delete(key)
  heaps.liveStale.delete(key)
  heaps.liveDone.delete(key)
  heaps.expiries.delete(key)
  if (!candidate) {
    return
  }
  const expired = candidate.expiresAt !== null && candidate.expiresAt < now
  if (candidate.kind === 'dead') {
    heaps.dead.set(key, candidate.rank)
  } else if (candidate.kind === 'unprovable') {
    if (expired) {
      heaps.dead.set(key, candidate.rank)
    } else {
      heaps.fresh.set(key, candidate.rank)
      if (candidate.expiresAt !== null) {
        heaps.expiries.set(key, candidate.expiresAt)
      }
    }
  } else if (candidate.kind === 'live-done') {
    if (expired) {
      heaps.liveStale.set(key, candidate.updatedAt)
    } else {
      heaps.liveDone.set(key, candidate.updatedAt)
      if (candidate.expiresAt !== null) {
        heaps.expiries.set(key, candidate.expiresAt)
      }
    }
  } else if (expired) {
    heaps.liveStale.set(key, candidate.updatedAt)
  } else if (candidate.expiresAt !== null) {
    heaps.expiries.set(key, candidate.expiresAt)
  }
}

type CapacityDraft = EvictionCandidateHeaps & {
  offset: number
  nextRank: number
  ranks: Map<string, number | null>
  candidates: Map<string, Candidate | null>
}
const drafts = new WeakMap<AppState['agentStatusByPaneKey'], CapacityDraft>()

export function projectionEvictionKeys(
  data: AgentStatusProjectionState,
  statuses: AppState['agentStatusByPaneKey'],
  layouts: AppState['terminalLayoutsByTabId'],
  protectedKey: string,
  now: number,
  max: number,
  activeWorktreeId: string | null = null
): string[] {
  if (statuses.size <= max) {
    return []
  }
  let draft = drafts.get(statuses)
  if (!draft || draft.offset > statuses.replacementCount) {
    draft = {
      offset: 0,
      nextRank: data.nextRank,
      ranks: new Map(),
      candidates: new Map(),
      dead: data.deadCandidates.fork(),
      fresh: data.freshCandidates.fork(),
      liveStale: data.liveStaleCandidates.fork(),
      liveDone: data.liveDoneCandidates.fork(),
      expiries: data.candidateExpiries.fork()
    }
    drafts.set(statuses, draft)
  }
  const classify = classifyPaneKeyLiveness(layouts, data.represented)
  for (const [key, row] of statuses.replacementsSince(draft.offset)) {
    const rank = row
      ? draft.ranks.has(key)
        ? (draft.ranks.get(key) ?? draft.nextRank++)
        : (data.ranks.get(key) ?? draft.nextRank++)
      : null
    draft.ranks.set(key, rank)
    const spec = row ? classifyEvictionCandidate(row, classify(key)) : null
    const candidate = spec ? { ...spec, rank: rank! } : null
    draft.candidates.set(key, candidate)
    placeEvictionCandidate(draft, key, candidate, now)
  }
  draft.offset = statuses.replacementCount
  for (const key of draft.expiries.takeDue(now)) {
    const candidate = draft.candidates.has(key)
      ? draft.candidates.get(key)
      : data.candidates.get(key)
    if (!candidate) {
      continue
    }
    if (candidate.kind === 'unprovable') {
      draft.fresh.delete(key)
      draft.dead.set(key, candidate.rank)
    } else if (candidate.kind === 'live-done' || candidate.kind === 'live-active') {
      draft.liveDone.delete(key)
      draft.liveStale.set(key, candidate.updatedAt)
    }
  }
  const needed = statuses.size - max
  const selectUnplaced = (heap: KeyedDeadlines, count: number): string[] =>
    count <= 0 || heap.size === 0
      ? []
      : heap
          .firstKeys(count + 1)
          .filter((key) => key !== protectedKey)
          .slice(0, count)
  const candidates = selectUnplaced(draft.dead, needed)
  if (candidates.length < needed) {
    candidates.push(...selectUnplaced(draft.fresh, needed - candidates.length))
  }
  if (candidates.length >= needed) {
    return candidates
  }
  // Every workspace on screen (each drawn grid cell, else the active one) is kept before the rest.
  const onScreen = new Set(onScreenWorkspaceIds(activeWorktreeId))
  const isActiveWorkspaceKey = (key: string): boolean => {
    if (!activeWorktreeId) {
      return false
    }
    const row = statuses.get(key)
    const worktreeId =
      row?.worktreeId ??
      data.represented.get(key)?.worktreeId ??
      data.ownerForSource.get(key) ??
      (() => {
        const tabId = row?.tabId ?? getTabIdFromPaneKey(key)
        return tabId ? data.tabWorktrees.get(tabId) : undefined
      })()
    return worktreeId !== undefined && onScreen.has(worktreeId)
  }
  const selectLive = (
    heap: KeyedDeadlines,
    count: number
  ): { background: string[]; active: string[] } => {
    if (count <= 0 || heap.size === 0) {
      return { background: [], active: [] }
    }
    if (!activeWorktreeId) {
      return { background: selectUnplaced(heap, count), active: [] }
    }
    const background: string[] = []
    const active: string[] = []
    let limit = Math.min(heap.size, count + 1)
    while (true) {
      background.length = 0
      active.length = 0
      const keys = heap.firstKeys(limit)
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]
        if (key === protectedKey) {
          continue
        }
        if (isActiveWorkspaceKey(key)) {
          if (active.length < count) {
            active.push(key)
          }
        } else {
          background.push(key)
          if (background.length === count) {
            return { background, active }
          }
        }
      }
      if (limit >= heap.size) {
        return { background, active }
      }
      limit = Math.min(heap.size, limit * 2 + 16)
    }
  }
  const stale = selectLive(draft.liveStale, needed - candidates.length)
  candidates.push(...stale.background)
  const done =
    candidates.length < needed
      ? selectLive(draft.liveDone, needed - candidates.length)
      : { background: [], active: [] }
  candidates.push(...done.background)
  if (candidates.length < needed && stale.active.length > 0) {
    candidates.push(...stale.active.slice(0, needed - candidates.length))
  }
  if (candidates.length < needed && done.active.length > 0) {
    candidates.push(...done.active.slice(0, needed - candidates.length))
  }
  return candidates
}
