import type { AppState } from '../../types'
import {
  shouldHideWorkspaceCleanupCandidate,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissal
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { mapWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { withCleanupVisitEvidence } from '../../../../../shared/workspace-cleanup/workspace-last-active'
import {
  probeTerminalLiveness,
  shouldPreserveCleanupInspection
} from './workspace-cleanup-local-evidence'
import {
  buildWorkspaceCleanupLocalContextIndex,
  resolveWorkspaceCleanupCandidateLocalContext,
  type WorkspaceCleanupHostLocalContext,
  type WorkspaceCleanupLocalContextIndex
} from './workspace-cleanup-host-local-context'
import { getWorkspaceCleanupAgentEvidence } from './workspace-cleanup-agent-evidence'

export type WorkspaceCleanupEnrichOptions = {
  applyDismissals?: boolean
}

export type WorkspaceCleanupEnrichmentCacheEntry = {
  candidateRef: WorkspaceCleanupCandidate
  inputSignature: string
  localSignature: string
  candidate: WorkspaceCleanupCandidate
}

type WorkspaceCleanupEnrichmentProjection = {
  localContextIndex: WorkspaceCleanupLocalContextIndex
  agentEvidence: ReturnType<typeof getWorkspaceCleanupAgentEvidence>
}

export const WORKSPACE_CLEANUP_ENRICHMENT_CONCURRENCY = 8
const RECENT_VISIBLE_CONTEXT_MS = 24 * 60 * 60 * 1000
const LOCAL_ENRICHMENT_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'dismissed',
  'live-agent',
  'active-workspace',
  'dirty-editor-buffer',
  'running-terminal',
  'terminal-liveness-unknown',
  'recent-visible-context'
])

export async function enrichWorkspaceCleanupCandidates(
  candidates: readonly WorkspaceCleanupCandidate[],
  state: AppState,
  options: WorkspaceCleanupEnrichOptions = {}
): Promise<WorkspaceCleanupCandidate[]> {
  const projection = buildWorkspaceCleanupEnrichmentProjection(candidates, state)
  return mapWithConcurrency(candidates, WORKSPACE_CLEANUP_ENRICHMENT_CONCURRENCY, (candidate) =>
    enrichWorkspaceCleanupCandidate(candidate, state, projection, options)
  )
}

export async function enrichWorkspaceCleanupCandidatesWithCache(
  candidates: readonly WorkspaceCleanupCandidate[],
  state: AppState,
  cache: Map<string, WorkspaceCleanupEnrichmentCacheEntry>,
  options: WorkspaceCleanupEnrichOptions & { localStateUnchanged?: boolean } = {}
): Promise<WorkspaceCleanupCandidate[]> {
  const projection = buildWorkspaceCleanupEnrichmentProjection(candidates, state)
  return mapWithConcurrency(
    candidates,
    WORKSPACE_CLEANUP_ENRICHMENT_CONCURRENCY,
    async (candidate) => {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      const cached = cache.get(identity)
      if (options.localStateUnchanged === true && cached?.candidateRef === candidate) {
        return cached.candidate
      }
      const inputSignature = getWorkspaceCleanupCandidateInputSignature(candidate)
      const localContext = resolveWorkspaceCleanupCandidateLocalContext(
        candidate,
        state,
        projection.localContextIndex
      )
      const localSignature = getWorkspaceCleanupLocalStateSignature(
        candidate,
        state,
        projection,
        localContext,
        options
      )
      if (cached?.inputSignature === inputSignature && cached.localSignature === localSignature) {
        cached.candidateRef = candidate
        return cached.candidate
      }

      const enriched = await enrichWorkspaceCleanupCandidate(
        candidate,
        state,
        projection,
        options,
        localContext
      )
      cache.set(identity, {
        candidateRef: candidate,
        inputSignature,
        localSignature,
        candidate: enriched
      })
      return enriched
    }
  )
}

function buildWorkspaceCleanupEnrichmentProjection(
  candidates: readonly WorkspaceCleanupCandidate[],
  state: AppState
): WorkspaceCleanupEnrichmentProjection {
  return {
    localContextIndex: buildWorkspaceCleanupLocalContextIndex(candidates, state),
    agentEvidence: getWorkspaceCleanupAgentEvidence(state, candidates)
  }
}

function getWorkspaceCleanupCandidateInputSignature(candidate: WorkspaceCleanupCandidate): string {
  return JSON.stringify({
    fingerprint: candidate.fingerprint,
    blockers: candidate.blockers,
    reasons: candidate.reasons,
    git: candidate.git,
    lastActivityAt: candidate.lastActivityAt,
    createdAt: candidate.createdAt,
    path: candidate.path,
    branch: candidate.branch
  })
}

function getWorkspaceCleanupLocalStateSignature(
  candidate: WorkspaceCleanupCandidate,
  state: AppState,
  projection: WorkspaceCleanupEnrichmentProjection,
  localContext: WorkspaceCleanupHostLocalContext,
  options: WorkspaceCleanupEnrichOptions
): string {
  const { worktreeId } = candidate
  const tabIds = localContext.tabs.map((tab) => tab.id)
  const openFiles = localContext.openFiles.map((file) => ({
    id: file.id,
    isDirty: file.isDirty,
    hasDraft: state.editorDrafts[file.id] !== undefined
  }))
  const ptyIdsByTabId = Object.fromEntries(localContext.tabs.map((tab) => [tab.id, tab.ptyIds]))
  const rawPtyCountByTabId = Object.fromEntries(
    tabIds.map((tabId) => [tabId, state.ptyIdsByTabId[tabId]?.length ?? 0])
  )
  const runtimePaneTitlesByTabId = Object.fromEntries(
    tabIds.map((tabId) => [tabId, state.runtimePaneTitlesByTabId[tabId] ?? {}])
  )
  const terminalLayoutsByTabId = Object.fromEntries(
    tabIds.map((tabId) => [tabId, state.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId ?? {}])
  )
  const dismissal =
    options.applyDismissals === false
      ? null
      : (getWorkspaceCleanupDismissal(candidate, state.workspaceCleanupDismissals) ?? null)

  return JSON.stringify({
    active: localContext.isActive,
    hostId: localContext.hostId,
    tabs: localContext.tabs.map((tab) => ({ id: tab.id, title: tab.title })),
    ptyIdsByTabId,
    rawPtyCountByTabId,
    runtimePaneTitlesByTabId,
    terminalLayoutsByTabId,
    openFiles,
    browserTabCount: localContext.browserTabs.length,
    // Attributed like the sidebar, so a structured chat with no tab here still re-keys the row.
    agentEvidence: projection.agentEvidence.get(getWorkspaceCleanupCandidateIdentity(candidate)),
    lastVisitedAt:
      getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, {
        id: worktreeId,
        hostId: getWorkspaceCleanupCandidateHostId(candidate)
      }) ?? 0,
    viewed: localContext.viewed,
    dismissal
  })
}

async function enrichWorkspaceCleanupCandidate(
  candidate: WorkspaceCleanupCandidate,
  state: AppState,
  projection: WorkspaceCleanupEnrichmentProjection,
  options: WorkspaceCleanupEnrichOptions,
  resolvedLocalContext?: WorkspaceCleanupHostLocalContext
): Promise<WorkspaceCleanupCandidate> {
  const localContext =
    resolvedLocalContext ??
    resolveWorkspaceCleanupCandidateLocalContext(candidate, state, projection.localContextIndex)
  const { tabs, openFiles } = localContext
  const dirtyEditorBuffers = openFiles.filter(
    (file) => file.isDirty || state.editorDrafts[file.id] !== undefined
  )
  const cleanEditorTabCount = openFiles.length - dirtyEditorBuffers.length
  const browserTabCount = localContext.browserTabs.length
  const finishedAgentCount =
    projection.agentEvidence.get(getWorkspaceCleanupCandidateIdentity(candidate))
      ?.finishedAgentCount ?? null
  const blockers: WorkspaceCleanupBlocker[] = candidate.blockers.filter(
    (blocker) => !LOCAL_ENRICHMENT_BLOCKERS.has(blocker)
  )
  const preserveCleanupInspection = shouldPreserveCleanupInspection(candidate, state)

  if (localContext.isActive) {
    blockers.push('active-workspace')
  }
  if (dirtyEditorBuffers.length > 0) {
    blockers.push('dirty-editor-buffer')
  }
  if (
    projection.agentEvidence.get(getWorkspaceCleanupCandidateIdentity(candidate))?.status === 'live'
  ) {
    blockers.push('live-agent')
  }

  const terminalProbe = await probeTerminalLiveness(state, tabs, localContext.hostId)
  if (terminalProbe === 'running') {
    blockers.push('running-terminal')
  } else if (terminalProbe === 'unknown') {
    blockers.push('terminal-liveness-unknown')
  }

  const lastVisitedAt =
    getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, {
      id: candidate.worktreeId,
      hostId: getWorkspaceCleanupCandidateHostId(candidate)
    }) ?? 0
  const hasVisibleContext = cleanEditorTabCount > 0 || browserTabCount > 0
  if (
    hasVisibleContext &&
    !preserveCleanupInspection &&
    lastVisitedAt > 0 &&
    Date.now() - lastVisitedAt <= RECENT_VISIBLE_CONTEXT_MS
  ) {
    blockers.push('recent-visible-context')
  }

  // Why the client: visits live here, and a remote host's scan never sees them.
  const enriched: WorkspaceCleanupCandidate = {
    ...withCleanupVisitEvidence(candidate, lastVisitedAt, Date.now()),
    blockers: [...new Set(blockers)],
    localContext: {
      ...candidate.localContext,
      terminalTabCount: tabs.length,
      cleanEditorTabCount,
      browserTabCount,
      finishedAgentCount
    }
  }

  return options.applyDismissals === false
    ? enriched
    : applyWorkspaceCleanupDismissal(enriched, state.workspaceCleanupDismissals)
}

/** Adds or drops the `dismissed` blocker so it matches `dismissals`. */
export function applyWorkspaceCleanupDismissal(
  candidate: WorkspaceCleanupCandidate,
  dismissals: Record<string, WorkspaceCleanupDismissal>
): WorkspaceCleanupCandidate {
  const dismissed = shouldHideWorkspaceCleanupCandidate(
    candidate,
    getWorkspaceCleanupDismissal(candidate, dismissals)
  )
  if (dismissed === candidate.blockers.includes('dismissed')) {
    return candidate
  }
  return {
    ...candidate,
    blockers: dismissed
      ? [...candidate.blockers, 'dismissed']
      : candidate.blockers.filter((blocker) => blocker !== 'dismissed')
  }
}

function getWorkspaceCleanupDismissal(
  candidate: WorkspaceCleanupCandidate,
  dismissals: Record<string, WorkspaceCleanupDismissal>
): WorkspaceCleanupDismissal | undefined {
  return (
    dismissals[getWorkspaceCleanupCandidateIdentity(candidate)] ?? dismissals[candidate.worktreeId]
  )
}
