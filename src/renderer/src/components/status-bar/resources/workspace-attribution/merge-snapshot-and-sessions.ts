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
  RuntimeHostResourceSample,
  UnifiedProjectGroup,
  UnifiedSessionRow,
  UnifiedWorktreeRow
} from './resource-usage-merge-types'
import type { PtyListedSession as DaemonSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import {
  buildResourceSessionBindingIndex,
  type ResourceSessionBindingIndex
} from './resource-session-bindings'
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

/** What the steps of one merge share. */
type MergeRun = {
  ctx: MergeContext
  t: Translate | undefined
  cache: ResourceMergeCache | undefined
  inputs: readonly unknown[]
  groups: ProjectGroupAssembly
  index: ResourceSessionBindingIndex
  daemonSessionsById: ReadonlyMap<string, DaemonSession>
  seenSessionIds: Set<string>
}

export function mergeSnapshotAndSessions(
  snapshot: MemorySnapshot | null,
  daemonSessions: readonly DaemonSession[],
  ctx: MergeContext,
  t?: Translate,
  cache?: ResourceMergeCache
): UnifiedProjectGroup[] {
  const run: MergeRun = {
    ctx,
    t,
    cache,
    inputs: placementInputs(ctx),
    groups: new ProjectGroupAssembly(),
    // Include deferred wake hints so inactive restored sessions cannot become reclaimable orphans before their panes mount.
    index: buildResourceSessionBindingIndex(ctx),
    // Only the daemon inventory supplies ownership and incarnation evidence.
    daemonSessionsById: new Map(daemonSessions.map((session) => [session.id, session])),
    seenSessionIds: new Set()
  }
  const nextSamples = new Map<string, SampleChatRows>()
  if (snapshot) {
    nextSamples.set(LOCAL_SAMPLE, addLocalSample(run, snapshot.worktrees))
  }
  for (const host of ctx.runtimeHostResources ?? []) {
    nextSamples.set(host.hostId, addPairedHostSample(run, host))
  }
  if (cache) {
    cache.bySample = nextSamples
  }
  for (const session of daemonSessions) {
    if (!run.seenSessionIds.has(session.id)) {
      run.seenSessionIds.add(session.id)
      addUnsampledSession(run, session)
    }
  }
  addBrowserTabs(run)
  return run.groups.finish()
}

/** Terminal rows are rebuilt; chat-only rows are grouped once per sample. Returns the sample's next cache entry. */
function addLocalSample(run: MergeRun, source: readonly WorktreeMemory[]): SampleChatRows {
  const cached = chatRowGroupsFor(run.cache, LOCAL_SAMPLE, source, run.inputs)
  // A changed sample is classified in this one pass. Its terminal rows are listed once it has chats,
  // so a later merge of the same sample never visits its chat rows.
  const chatOnly: WorktreeMemory[] = []
  let terminalSamples: WorktreeMemory[] | undefined
  // A terminal row's chats keep their earlier list while they render the same, so its chat rows don't redraw.
  const priorMixedChats = run.cache?.bySample.get(LOCAL_SAMPLE)?.mixedChats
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
    const placement = localSamplePlacement(run.ctx, wt)
    if (!placement) {
      continue
    }
    const chats = wt.chats && reuseChats(priorMixedChats?.get(wt.worktreeId), wt.chats)
    if (chats) {
      ;(mixedChats ??= new Map()).set(wt.worktreeId, chats)
    }
    addSampledRow(run, wt, placement, chats)
  }
  const groups =
    cached?.groups ??
    buildChatRowGroups(
      chatOnly,
      (wt) => localSamplePlacement(run.ctx, wt),
      priorChatRowGroups(run.cache, LOCAL_SAMPLE, run.inputs)
    )
  for (const part of groups) {
    run.groups.addChatRowGroup(part)
  }
  return cached
    ? { ...cached, mixedChats }
    : { source, inputs: run.inputs, groups, terminalSamples, mixedChats }
}

/** Rows only its own server can end. Returns the sample's next cache entry. */
function addPairedHostSample(run: MergeRun, host: RuntimeHostResourceSample): SampleChatRows {
  const { hostId, worktrees } = host
  const place = (wt: WorktreeMemory) => pairedSamplePlacement(run.ctx, host, wt)
  const cached = chatRowGroupsFor(run.cache, hostId, worktrees, run.inputs)
  const terminalSamples =
    cached?.terminalSamples ?? worktrees.filter((wt) => wt.sessions.length > 0)
  const priorMixedChats = run.cache?.bySample.get(hostId)?.mixedChats
  const mixedChats = new Map<string, readonly ChatAgentMemory[]>()
  for (const wt of terminalSamples) {
    const chats = wt.chats && reuseChats(priorMixedChats?.get(wt.worktreeId), wt.chats)
    if (chats) {
      mixedChats.set(wt.worktreeId, chats)
    }
    addSampledRow(run, wt, place(wt), chats)
  }
  const groups =
    cached?.groups ??
    buildChatRowGroups(
      worktrees.filter((wt) => wt.sessions.length === 0),
      place,
      priorChatRowGroups(run.cache, hostId, run.inputs)
    )
  for (const part of groups) {
    run.groups.addChatRowGroup(part)
  }
  return { source: worktrees, inputs: run.inputs, groups, terminalSamples, mixedChats }
}

function addSampledRow(
  { ctx, groups, index, daemonSessionsById, seenSessionIds }: MergeRun,
  wt: WorktreeMemory,
  placement: SamplePlacement,
  chats: readonly ChatAgentMemory[] | undefined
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
      bound: ctx.workspaceSessionReady && index.boundPtyIds.has(s.sessionId),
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

/** A listed session that no sample showed, such as an SSH terminal. */
function addUnsampledSession(run: MergeRun, session: DaemonSession): void {
  const { ctx, groups, index } = run
  const tabId = index.ptyIdToTabId.get(session.id) ?? null
  // Prefer daemon metadata; older publishers may only encode the workspace in the session id.
  const worktreeId =
    (tabId && index.tabIdToWorktreeId.get(tabId)) ||
    session.worktreeId ||
    workspaceOfPtyId(session.id)
  const placement = worktreeId
    ? workspacePlacement(ctx, worktreeId)
    : {
        worktreeId: `${UNATTRIBUTED_REPO_ID}::${session.id}`,
        worktreeName: session.title || session.id.slice(0, 12),
        repoId: UNATTRIBUTED_REPO_ID,
        repoName: getUnattributedRepoName(run.t)
      }
  // Local/SSH daemon inventory cannot grant kill actions for paired-host PTYs.
  const { isRemote, runtimeHostId } = resolveResourceWorkspaceHost(
    ctx,
    placement.worktreeId,
    placement.repoId
  )
  if (runtimeHostId) {
    return
  }
  const row =
    groups.rowToUpdate(placement.repoId, placement.worktreeId) ??
    groups.appendNewRow(unsampledRow(placement, isRemote))
  row.sessions.push({
    sessionId: session.id,
    incarnationId: session.incarnationId,
    paneKey: index.paneKeyByPtyId.get(session.id) ?? null,
    pid: 0,
    label: resolveDaemonSessionLabel(session, worktreeId, tabId, NO_RUNTIME_PANE_TITLES, index),
    liveTitleTabId: daemonSessionLiveTitleTabId(worktreeId, tabId, index),
    bound: ctx.workspaceSessionReady && index.boundPtyIds.has(session.id),
    agentOwnership: session.agentOwnership,
    tabId,
    cpu: null,
    memory: null,
    hasLocalSamples: false,
    ...(session.heldByOtherWindow ? { readOnly: true } : {})
  })
}

function addBrowserTabs({ ctx, groups }: MergeRun): void {
  for (const [worktreeId, browsers] of Object.entries(ctx.browserTabsByWorktree ?? {})) {
    const worktree = ctx.worktreeById?.get(worktreeId)
    if (!worktree || browsers.length === 0) {
      continue
    }
    const { repoId, displayName: worktreeName } = worktree
    const repoName = ctx.repoDisplayNameById.get(repoId) || repoId
    const row =
      groups.rowToUpdate(repoId, worktreeId) ??
      groups.appendNewRow(
        unsampledRow(
          { worktreeId, worktreeName, repoId, repoName },
          resolveResourceWorkspaceHost(ctx, worktreeId, repoId).isRemote
        )
      )
    row.browsers = browsers
  }
}

type RowPlacement = Pick<UnifiedWorktreeRow, 'worktreeId' | 'worktreeName' | 'repoId' | 'repoName'>

function workspacePlacement(ctx: MergeContext, worktreeId: string): RowPlacement {
  const worktree = resolveResourceFolderWorkspace(ctx, worktreeId)
  const repoId = worktree?.repoId ?? getRepoIdFromWorktreeId(worktreeId)
  return {
    worktreeId,
    worktreeName: worktree?.displayName?.trim() || deriveWorktreeNameFromWorktreeId(worktreeId),
    repoId,
    repoName: ctx.repoDisplayNameById.get(repoId) || repoId
  }
}

function unsampledRow(placement: RowPlacement, isRemote: boolean): UnifiedWorktreeRow {
  return {
    ...placement,
    cpu: null,
    memory: null,
    history: [],
    hasLocalSamples: false,
    isRemote,
    sessions: [],
    browsers: []
  }
}
