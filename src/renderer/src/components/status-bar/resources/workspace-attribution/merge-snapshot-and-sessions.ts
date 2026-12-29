/** Merge local/paired-host samples and daemon sessions by project/workspace; unsampled metrics are null and paired rows are read-only. */

import type {
  ChatAgentMemory,
  MemorySnapshot,
  WorktreeMemory
} from '../../../../../../shared/diagnostics/process-stats-types'
import { workspaceOfPtyId } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import type {
  MergeContext,
  UnifiedProjectGroup,
  UnifiedSessionRow
} from './resource-usage-merge-types'
import type { PtyListedSession as DaemonSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { buildResourceSessionBindingIndex } from './resource-session-bindings'
import {
  resolveResourceFolderWorkspace,
  resolveResourceWorkspaceHost
} from './resource-workspace-host'
import {
  daemonSessionLiveTitleTabId,
  deriveWorktreeNameFromWorktreeId,
  resolveDaemonSessionLabel,
  resolveSnapshotSessionLabel
} from './resource-session-labels'
import {
  localSamplePlacement,
  pairedSamplePlacement,
  placementInputs,
  type SamplePlacement
} from './resource-sample-placement'
import {
  buildChatRowGroups,
  chatRowGroupsFor,
  priorChatRowGroups,
  reuseChats,
  type ResourceMergeCache,
  type SampleChatRows
} from './resource-chat-row-groups'
import { ProjectGroupAssembly } from './resource-project-group-assembly'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export const UNATTRIBUTED_REPO_ID = '__unattributed__'

const LOCAL_SAMPLE = 'local'
const NO_RUNTIME_PANE_TITLES = { runtimePaneTitlesByTabId: {} }
function getUnattributedRepoName(t: Translate = translate): string {
  return t('auto.components.status.bar.mergeSnapshotAndSessions.unattributed', 'Unattributed')
}

export function mergeSnapshotAndSessions(
  snapshot: MemorySnapshot | null,
  daemonSessions: readonly DaemonSession[],
  ctx: MergeContext,
  t?: Translate,
  cache?: ResourceMergeCache
): UnifiedProjectGroup[] {
  const groups = new ProjectGroupAssembly()
  const seenSessionIds = new Set<string>()
  // Include deferred wake hints so inactive restored sessions cannot become reclaimable orphans before their panes mount.
  const index = buildResourceSessionBindingIndex(ctx)
  const boundPtyIds = index.boundPtyIds
  // Only the daemon inventory supplies ownership and incarnation evidence.
  const daemonSessionsById = new Map(daemonSessions.map((session) => [session.id, session]))

  function ingestSampledWorktree(
    wt: WorktreeMemory,
    placement: SamplePlacement,
    chats: readonly ChatAgentMemory[] | undefined = wt.chats
  ): void {
    const { readOnly, ...rowPlacement } = placement
    const sessions: UnifiedSessionRow[] = wt.sessions.map((s) => {
      seenSessionIds.add(s.sessionId)
      const tabId = index.ptyIdToTabId.get(s.sessionId) ?? null
      const daemonSession = daemonSessionsById.get(s.sessionId)
      return {
        sessionId: s.sessionId,
        incarnationId: daemonSession?.incarnationId,
        paneKey: readOnly ? s.paneKey : (index.paneKeyByPtyId.get(s.sessionId) ?? s.paneKey),
        pid: s.pid,
        label: resolveSnapshotSessionLabel(s, placement.worktreeId, index, tabId),
        bound: ctx.workspaceSessionReady && boundPtyIds.has(s.sessionId),
        agentOwnership: daemonSession?.agentOwnership ?? 'unknown',
        tabId,
        cpu: s.cpu,
        memory: s.memory,
        hasLocalSamples: true,
        ...(readOnly || daemonSession?.heldByOtherWindow ? { readOnly: true } : {})
      }
    })
    groups.appendNewRow({
      ...rowPlacement,
      cpu: wt.cpu,
      memory: wt.memory,
      history: wt.history,
      hasLocalSamples: true,
      sessions,
      chats,
      browsers: []
    })
  }

  // ── Step 1: sampled workspaces. Terminal rows are rebuilt; chat-only rows are grouped once per sample.
  const nextSamples = new Map<string, SampleChatRows>()
  const inputs = placementInputs(ctx)
  const source = snapshot?.worktrees ?? []
  const cached = chatRowGroupsFor(cache, LOCAL_SAMPLE, source, inputs)
  // A changed sample is classified in this one pass. Its terminal rows are listed once it has chats,
  // so a later merge of the same sample never visits its chat rows.
  const chatOnly: WorktreeMemory[] = []
  let terminalSamples: WorktreeMemory[] | undefined
  // A terminal row's chats keep their earlier list while they render the same, so its chat rows don't redraw.
  const priorMixedChats = cache?.bySample.get(LOCAL_SAMPLE)?.mixedChats
  let mixedChats: Map<string, readonly ChatAgentMemory[]> | undefined
  const ingestSource = cached ? (cached.terminalSamples ?? source) : source
  for (let i = 0; i < ingestSource.length; i++) {
    const wt = ingestSource[i]
    if (!cached) {
      if (wt.sessions.length === 0) {
        terminalSamples ??= source.slice(0, i)
        chatOnly.push(wt)
        continue
      }
      terminalSamples?.push(wt)
    }
    const placement = localSamplePlacement(ctx, wt)
    if (!placement) {
      continue
    }
    let chats: readonly ChatAgentMemory[] | undefined = wt.chats
    if (chats) {
      chats = reuseChats(priorMixedChats?.get(wt.worktreeId), chats)
      ;(mixedChats ??= new Map()).set(wt.worktreeId, chats)
    }
    ingestSampledWorktree(wt, placement, chats)
  }
  const localGroups =
    cached?.groups ??
    buildChatRowGroups(
      chatOnly,
      (wt) => localSamplePlacement(ctx, wt),
      priorChatRowGroups(cache, LOCAL_SAMPLE, inputs)
    )
  if (snapshot) {
    nextSamples.set(
      LOCAL_SAMPLE,
      cached
        ? { ...cached, mixedChats }
        : { source, inputs, groups: localGroups, terminalSamples, mixedChats }
    )
  }
  for (const part of localGroups) {
    groups.addChatRowGroup(part)
  }

  for (const host of ctx.runtimeHostResources ?? []) {
    const place = (wt: WorktreeMemory) => pairedSamplePlacement(ctx, host, wt)
    const hit = chatRowGroupsFor(cache, host.hostId, host.worktrees, inputs)
    const terminals = hit?.terminalSamples ?? host.worktrees.filter((wt) => wt.sessions.length > 0)
    const prior = cache?.bySample.get(host.hostId)?.mixedChats
    const hostChats = new Map<string, readonly ChatAgentMemory[]>()
    for (const wt of terminals) {
      const chats = wt.chats && reuseChats(prior?.get(wt.worktreeId), wt.chats)
      if (chats) {
        hostChats.set(wt.worktreeId, chats)
      }
      ingestSampledWorktree(wt, place(wt), chats)
    }
    const chatOnly = host.worktrees.filter((wt) => !hit && wt.sessions.length === 0)
    const hostGroups =
      hit?.groups ??
      buildChatRowGroups(chatOnly, place, priorChatRowGroups(cache, host.hostId, inputs))
    nextSamples.set(host.hostId, {
      source: host.worktrees,
      inputs,
      groups: hostGroups,
      terminalSamples: terminals,
      mixedChats: hostChats
    })
    for (const part of hostGroups) {
      groups.addChatRowGroup(part)
    }
  }
  if (cache) {
    cache.bySample = nextSamples
  }

  for (const session of daemonSessions) {
    if (seenSessionIds.has(session.id)) {
      continue
    }
    seenSessionIds.add(session.id)

    const tabId = index.ptyIdToTabId.get(session.id) ?? null
    let worktreeId = tabId ? (index.tabIdToWorktreeId.get(tabId) ?? null) : null

    // Prefer daemon metadata; older publishers may only encode the workspace in the session id.
    if (!worktreeId) {
      worktreeId = session.worktreeId || workspaceOfPtyId(session.id)
    }

    const isUnattributed = !worktreeId
    const finalWorktreeId = worktreeId ?? `${UNATTRIBUTED_REPO_ID}::${session.id}`
    const worktree = resolveResourceFolderWorkspace(ctx, finalWorktreeId)
    const finalRepoId = isUnattributed
      ? UNATTRIBUTED_REPO_ID
      : (worktree?.repoId ?? getRepoIdFromWorktreeId(finalWorktreeId))
    const finalRepoName = isUnattributed
      ? getUnattributedRepoName(t)
      : ctx.repoDisplayNameById.get(finalRepoId) || finalRepoId
    const finalWorktreeName = isUnattributed
      ? session.title || session.id.slice(0, 12)
      : worktree?.displayName?.trim() || deriveWorktreeNameFromWorktreeId(finalWorktreeId)

    // Local/SSH daemon inventory cannot grant kill actions for paired-host PTYs.
    const { isRemote, runtimeHostId } = resolveResourceWorkspaceHost(
      ctx,
      finalWorktreeId,
      finalRepoId
    )
    if (runtimeHostId) {
      continue
    }

    const row =
      groups.rowToUpdate(finalRepoId, finalWorktreeId) ??
      groups.appendNewRow({
        worktreeId: finalWorktreeId,
        worktreeName: finalWorktreeName,
        repoId: finalRepoId,
        repoName: finalRepoName,
        cpu: null,
        memory: null,
        history: [],
        hasLocalSamples: false,
        isRemote,
        sessions: [],
        browsers: []
      })

    row.sessions.push({
      sessionId: session.id,
      incarnationId: session.incarnationId,
      paneKey: index.paneKeyByPtyId.get(session.id) ?? null,
      pid: 0,
      label: resolveDaemonSessionLabel(session, worktreeId, tabId, NO_RUNTIME_PANE_TITLES, index),
      liveTitleTabId: daemonSessionLiveTitleTabId(worktreeId, tabId, index),
      bound: ctx.workspaceSessionReady && boundPtyIds.has(session.id),
      agentOwnership: session.agentOwnership,
      tabId,
      cpu: null,
      memory: null,
      hasLocalSamples: false,
      ...(session.heldByOtherWindow ? { readOnly: true } : {})
    })
  }

  for (const [worktreeId, browsers] of Object.entries(ctx.browserTabsByWorktree ?? {})) {
    const worktree = ctx.worktreeById?.get(worktreeId)
    if (!worktree || browsers.length === 0) {
      continue
    }
    const repoName = ctx.repoDisplayNameById.get(worktree.repoId) || worktree.repoId
    const row =
      groups.rowToUpdate(worktree.repoId, worktreeId) ??
      groups.appendNewRow({
        worktreeId,
        worktreeName: worktree.displayName,
        repoId: worktree.repoId,
        repoName,
        cpu: null,
        memory: null,
        history: [],
        hasLocalSamples: false,
        isRemote: resolveResourceWorkspaceHost(ctx, worktreeId, worktree.repoId).isRemote,
        sessions: [],
        browsers: []
      })
    row.browsers = browsers
  }

  return groups.finish()
}
