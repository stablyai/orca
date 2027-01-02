import type { AppState } from '../../types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '#shared/execution-host/execution-host-registry'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { indexExecutionHostsById } from '#shared/execution-host/managed-orcad-execution-host'
import type {
  WorkspaceCleanupBlocker,
  WorkspaceCleanupCandidate
} from '#shared/workspace-cleanup/workspace-cleanup'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity
} from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { withCleanupVisitEvidence } from '#shared/workspace-cleanup/workspace-last-active'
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
import {
  applyWorkspaceCleanupDismissal,
  getWorkspaceCleanupDismissal
} from './workspace-cleanup-dismissal'

type WorkspaceCleanupEnrichOptions = {
  applyDismissals?: boolean
}

export type WorkspaceCleanupEnrichmentCacheEntry = {
  candidateRef: WorkspaceCleanupCandidate
  inputSignature: string
  localSignature: string
  hasOtherWindowDirtyEditor: boolean
  candidate: WorkspaceCleanupCandidate
}

type WorkspaceCleanupEnrichmentProjection = {
  localContextIndex: WorkspaceCleanupLocalContextIndex
  agentEvidence: ReturnType<typeof getWorkspaceCleanupAgentEvidence>
  otherWindowDirtyEditorIdentities: ReadonlySet<string>
  hostLabelById: ReadonlyMap<ExecutionHostId, string>
}

const WORKSPACE_CLEANUP_ENRICHMENT_CONCURRENCY = 8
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
  const projection = await buildWorkspaceCleanupEnrichmentProjection(candidates, state)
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
  const projection = await buildWorkspaceCleanupEnrichmentProjection(candidates, state)
  return mapWithConcurrency(
    candidates,
    WORKSPACE_CLEANUP_ENRICHMENT_CONCURRENCY,
    async (candidate) => {
      const identity = getWorkspaceCleanupCandidateIdentity(candidate)
      const cached = cache.get(identity)
      const hasOtherWindowDirtyEditor = projection.otherWindowDirtyEditorIdentities.has(identity)
      if (
        options.localStateUnchanged === true &&
        cached?.candidateRef === candidate &&
        cached.hasOtherWindowDirtyEditor === hasOtherWindowDirtyEditor
      ) {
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
        hasOtherWindowDirtyEditor,
        candidate: enriched
      })
      return enriched
    }
  )
}

async function buildWorkspaceCleanupEnrichmentProjection(
  candidates: readonly WorkspaceCleanupCandidate[],
  state: AppState
): Promise<WorkspaceCleanupEnrichmentProjection> {
  const otherWindowDirtyEditorIdentities = new Set<string>()
  if (candidates.length > 0 && typeof window !== 'undefined') {
    const tabs = await window.api?.ownership?.listOtherWindowTabs?.(
      candidates.map((candidate) => ({
        hostId: getWorkspaceCleanupCandidateHostId(candidate),
        workspaceKey: candidate.worktreeId
      }))
    )
    for (const tab of tabs ?? []) {
      if (tab.isDirty) {
        // One window can hold files of two hosts under one workspace id.
        for (const hostId of [tab.hostId, tab.fileHostId ?? tab.hostId]) {
          otherWindowDirtyEditorIdentities.add(
            getWorkspaceCleanupHostIdentity(hostId, tab.workspaceKey)
          )
        }
      }
    }
  }
  return {
    localContextIndex: buildWorkspaceCleanupLocalContextIndex(candidates, state),
    agentEvidence: getWorkspaceCleanupAgentEvidence(state, candidates),
    otherWindowDirtyEditorIdentities,
    hostLabelById: getHostLabelById(state)
  }
}

/** The names the sidebar and the delete question show. */
function getHostLabelById(state: AppState): ReadonlyMap<ExecutionHostId, string> {
  const hosts = buildExecutionHostRegistry({
    repos: [],
    settings: null,
    hostSource: 'configured-only',
    sshTargetLabels: state.sshTargetLabels,
    sshConnectionStates: state.sshConnectionStates,
    runtimeEnvironments: state.runtimeEnvironments,
    hostLabelOverrides: getHostDisplayLabelOverrides(state.settings)
  })
  // An SSH host and its managed server are one machine; a rename reaches only the shown entry.
  return new Map([...indexExecutionHostsById(hosts)].map(([id, host]) => [id, host.label]))
}

function getWorkspaceCleanupCandidateInputSignature(candidate: WorkspaceCleanupCandidate): string {
  return JSON.stringify({
    fingerprint: candidate.fingerprint,
    blockers: candidate.blockers,
    reasons: candidate.reasons,
    git: candidate.git,
    lastActivityAt: candidate.lastActivityAt,
    activityUnreadable: candidate.activityUnreadable,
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
  const identity = getWorkspaceCleanupCandidateIdentity(candidate)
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
    hostLabel: projection.hostLabelById.get(getWorkspaceCleanupCandidateHostId(candidate)),
    tabs: localContext.tabs.map((tab) => ({ id: tab.id, title: tab.title })),
    ptyIdsByTabId,
    rawPtyCountByTabId,
    runtimePaneTitlesByTabId,
    terminalLayoutsByTabId,
    openFiles,
    hasOtherWindowDirtyEditor: projection.otherWindowDirtyEditorIdentities.has(identity),
    browserTabCount: localContext.browserTabs.length,
    // Attributed like the sidebar, so a structured chat with no tab here still re-keys the row.
    agentEvidence: projection.agentEvidence.get(identity),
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
  const identity = getWorkspaceCleanupCandidateIdentity(candidate)
  const evidence = projection.agentEvidence.get(identity)
  const finishedAgentCount = evidence?.finishedAgentCount ?? null
  const blockers: WorkspaceCleanupBlocker[] = candidate.blockers.filter(
    (blocker) => !LOCAL_ENRICHMENT_BLOCKERS.has(blocker)
  )
  const preserveCleanupInspection = shouldPreserveCleanupInspection(candidate, state)

  if (localContext.isActive) {
    blockers.push('active-workspace')
  }
  if (dirtyEditorBuffers.length > 0 || projection.otherWindowDirtyEditorIdentities.has(identity)) {
    blockers.push('dirty-editor-buffer')
  }
  if (evidence?.status === 'live') {
    blockers.push('live-agent')
  }

  const terminalProbe = await probeTerminalLiveness(state, tabs, localContext.hostId)
  if (terminalProbe === 'running') {
    blockers.push('running-terminal')
  }
  if (terminalProbe === 'unknown' || evidence?.unresolvedDispatch) {
    blockers.push('terminal-liveness-unknown')
  }

  const hostId = getWorkspaceCleanupCandidateHostId(candidate)
  const lastVisitedAt =
    getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, {
      id: candidate.worktreeId,
      hostId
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
    // Deleting a cloud VM's last workspace forgets its server, and the finished row still names it.
    hostLabel: projection.hostLabelById.get(hostId) ?? candidate.hostLabel,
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
