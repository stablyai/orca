import { useMemo } from 'react'
import { generatedSessionTitle } from '#shared/ai-vault/contracts/ai-vault-session-title'
import { canResumeAiVaultSearchHit } from '@/components/right-sidebar/ai-vault/search/ai-vault-search-session'
import type { AiVaultHistoryFilters } from '@/components/right-sidebar/ai-vault/scope/use-persisted-ai-vault-view-options'
import type { AiVaultResumeInChatEligibility } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat'
import {
  aiVaultSessionRowResumeGating,
  type AiVaultSessionResumeState
} from '@/lib/agent-session/resume/history/ai-vault-session-resume'
import type {
  AiVaultGroup,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import {
  filterAiVaultSessions,
  matchesAiVaultSessionKind,
  groupAiVaultSessions,
  isAiVaultSessionEmpty,
  type AiVaultSessionFilterState
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { useNoProjectSessions } from './use-no-project-sessions'
// Keep renderer imports stable while mobile reuses the shared core; Metro cannot import renderer code.

/** What the list renders: a null label is a group of rows with no header of its own. */
export type AiVaultSessionListGroup = {
  key: string
  label: string | null
  sessions: AiVaultSession[]
}

/** Rows that list as one, as a group room's members: placed before filters run, folded after. */
export type AiVaultRoomRows = {
  place: (rows: readonly AiVaultSession[]) => readonly AiVaultSession[]
  fold: (rows: readonly AiVaultSession[]) => readonly AiVaultSession[]
}

const keepRows = (rows: readonly AiVaultSession[]): readonly AiVaultSession[] => rows
const KEEP_ROWS: AiVaultRoomRows = { place: keepRows, fold: keepRows }

/** Browse groups title-filtered sessions; search lists hits as given, or title matches until hits arrive. */
export type AiVaultPanelListMode = 'browse' | 'search-hits' | 'search-titles'

export function useAiVaultPanelSessions(
  sessions: readonly AiVaultSession[],
  mode: AiVaultPanelListMode,
  group: AiVaultGroup,
  {
    query,
    agents,
    scope,
    sort,
    activeWorktreePaths,
    activeProjectKey,
    sessionProjectById,
    projectLabelByKey,
    sessionKind,
    hideEmptySessions,
    historyFilters,
    getSessionResumeState,
    getSessionResumeInChat,
    isStructuredSessionOpen,
    alwaysHideEmptySessions = false,
    searchHits,
    titleFallback = null,
    roomRows = KEEP_ROWS
  }: AiVaultSessionFilterState & {
    /** Hide empty rows whatever the sidebar's setting. A hit with a text match stays: the index may
     * not have counted its turns yet, while an operator-only query lists sessions with no evidence. */
    historyFilters?: AiVaultHistoryFilters
    getSessionResumeState: (session: AiVaultSession) => AiVaultSessionResumeState
    getSessionResumeInChat: (session: AiVaultSession) => AiVaultResumeInChatEligibility
    isStructuredSessionOpen: (session: AiVaultSession) => boolean
    alwaysHideEmptySessions?: boolean
    searchHits?: ReadonlyMap<string, AiVaultSearchHit>
    /** History to title-filter and list after the hits, when no hit matched message text. */
    titleFallback?: readonly AiVaultSession[] | null
    roomRows?: AiVaultRoomRows
  }
) {
  // Only the picker's hit filter reads hits; other lists don't recompute on a new hit map.
  const hitEvidence = alwaysHideEmptySessions && mode === 'search-hits' ? searchHits : undefined
  const { matchingSessions: candidates, narrowed } = useMemo(() => {
    const titleMatches = (rows: readonly AiVaultSession[]) =>
      filterAiVaultSessions(roomRows.place(rows), {
        query,
        agents,
        scope,
        sort,
        activeWorktreePaths,
        activeProjectKey,
        sessionProjectById,
        projectLabelByKey,
        hideEmptySessions: alwaysHideEmptySessions || hideEmptySessions
      })
    if (mode !== 'search-hits') {
      const matches = titleMatches(sessions)
      return {
        matchingSessions: roomRows.fold(matches),
        narrowed: mode === 'browse' && matches.length < sessions.length
      }
    }
    const placed = roomRows.place(sessions)
    const listedHits = hitEvidence
      ? placed.filter(
          (session) =>
            hitEvidence.get(session.id)?.evidence != null || !isAiVaultSessionEmpty(session)
        )
      : placed
    if (!titleFallback) {
      return { matchingSessions: roomRows.fold(listedHits), narrowed: false }
    }
    const listed = new Set(listedHits.flatMap(sessionIdentities))
    // Folded together, so a room with a member on each side still lists once.
    const matchingSessions = roomRows.fold([
      ...listedHits,
      ...titleMatches(titleFallback).filter(
        (session) => !sessionIdentities(session).some((identity) => listed.has(identity))
      )
    ])
    return { matchingSessions, narrowed: false }
  }, [
    mode,
    sessions,
    query,
    agents,
    scope,
    sort,
    activeWorktreePaths,
    activeProjectKey,
    sessionProjectById,
    projectLabelByKey,
    hideEmptySessions,
    alwaysHideEmptySessions,
    hitEvidence,
    titleFallback,
    roomRows
  ])
  const { resumableOnly, hideGeneratedTitles } = historyFilters ?? {}
  const resumeHits = resumableOnly && mode === 'search-hits' ? searchHits : undefined
  const matchingSessions = useMemo(() => {
    if (!resumableOnly && !hideGeneratedTitles) {
      return candidates
    }
    return candidates.filter((session) => {
      if (
        hideGeneratedTitles &&
        session.titleKind !== 'named' &&
        session.title === generatedSessionTitle(session.agent, session.sessionId)
      ) {
        return false
      }
      if (!resumableOnly || (session.structuredSession && isStructuredSessionOpen(session))) {
        return true
      }
      const hit = resumeHits?.get(session.id)
      if (hit && !canResumeAiVaultSearchHit(hit)) {
        return false
      }
      if (!session.structuredSession) {
        return getSessionResumeInChat(session).available
      }
      const state = getSessionResumeState(session)
      return (
        Boolean(state.worktreeId) && !aiVaultSessionRowResumeGating(session, state).resumeDisabled
      )
    })
  }, [
    candidates,
    resumableOnly,
    hideGeneratedTitles,
    resumeHits,
    isStructuredSessionOpen,
    getSessionResumeState,
    getSessionResumeInChat
  ])
  // Folded like the list, so a room's other members never read as hidden; unfiltered rows are already folded.
  const narrowedTotal = useMemo(
    () => (narrowed ? roomRows.fold(sessions).length : null),
    [narrowed, roomRows, sessions]
  )
  // Count the same deduplicated rows that each session-type choice will list.
  const { filteredSessions, counts } = useMemo(() => {
    const all = matchingSessions.length
    const subagents = matchingSessions.reduce(
      (count, session) => count + Number(matchesAiVaultSessionKind(session, 'subagents')),
      0
    )
    return {
      counts: { all, main: all - subagents, subagents },
      filteredSessions:
        !sessionKind || sessionKind === 'all'
          ? matchingSessions
          : matchingSessions.filter((session) => matchesAiVaultSessionKind(session, sessionKind))
    }
  }, [matchingSessions, sessionKind])
  const groupedProjectById = useNoProjectSessions(
    mode === 'browse' && group === 'project',
    filteredSessions,
    sessionProjectById
  )
  const groups = useMemo<AiVaultSessionListGroup[]>(
    () =>
      mode !== 'browse'
        ? filteredSessions.length === 0
          ? []
          : // The results bar above the list carries the count, so this group only holds rows.
            [{ key: 'search-results', label: null, sessions: [...filteredSessions] }]
        : groupAiVaultSessions(filteredSessions, group, {
            sessionProjectById: groupedProjectById,
            projectLabelByKey
          }),
    [mode, filteredSessions, group, projectLabelByKey, groupedProjectById]
  )
  return { filteredSessions, counts, groups, loadedCount: narrowedTotal ?? candidates.length }
}

// A hit and its history row share host, agent and session id; a redacted hit has no path.
// A chat also answers to its chat id, whichever of its conversations each side holds, and a
// transcript adopted into a chat since history loaded still answers to its own id.
function sessionIdentities(session: AiVaultSession): string[] {
  const transcript = JSON.stringify([session.executionHostId, session.agent, session.sessionId])
  return session.structuredSession
    ? [transcript, JSON.stringify([session.executionHostId, session.structuredSession.sessionId])]
    : [transcript]
}
