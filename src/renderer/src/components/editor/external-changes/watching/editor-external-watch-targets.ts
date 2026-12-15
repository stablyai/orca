import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import {
  applyLocalDocumentWatchVisibility,
  collectLocalDocumentWatchCandidates,
  readDocumentVisibilityInputs,
  type LocalDocumentWatchCandidate
} from './editor-local-document-watch-targets'
import {
  canWatchLocalWindowsWslAliases,
  getEditorExternalWatchTargetKey,
  getLocalWindowsWslAliasOption,
  getOpenFileRuntimeOwner,
  getOpenFileWatchConsumer,
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTarget,
  type EditorExternalWatchTargetState
} from './editor-external-watch-target-rows'
import { selectWatchEligibleWorkspaceIds } from './editor-external-watch-scope'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getExplorerWatchView,
  getSidebarWatchConsumer,
  type WatchConsumer
} from './editor-external-sidebar-watch'

export {
  getEditorExternalWatchTargetKey,
  getLocalWindowsWslAliasOption,
  getOpenFileRuntimeOwner,
  getOpenFileWatchConsumer,
  type EditorExternalWatchTarget,
  type EditorExternalWatchTargetState
}

type WatchedTargetsSnapshot = {
  targets: EditorExternalWatchTarget[]
  targetsKey: string
  /** Keys of open-tab targets the background trim left unwatched; a later add of one must re-read its tabs. */
  unwatchedTargetKeys: ReadonlySet<string>
  unwatchedTargetsKey: string
}

type BaseStage = {
  eligible: ReadonlySet<string>
  targets: ReadonlyMap<string, EditorExternalWatchTarget>
  unwatched: ReadonlySet<string>
  candidates: readonly LocalDocumentWatchCandidate[]
  wtIds: readonly string[]
}

const NO_SECTION_TARGETS: readonly EditorExternalWatchTarget[] = []
let cachedBaseInputs: readonly unknown[] | null = null
let cachedBase: BaseStage | null = null
let cachedVis: readonly unknown[] | null = null
let cachedSnap: WatchedTargetsSnapshot = {
  targets: [],
  targetsKey: '',
  unwatchedTargetKeys: new Set(),
  unwatchedTargetsKey: ''
}

function addWatchConsumer(
  consumersByWorktreeId: Map<string, Map<string, WatchConsumer>>,
  worktreeId: string,
  consumer: WatchConsumer
): void {
  let consumers = consumersByWorktreeId.get(worktreeId)
  if (!consumers) {
    consumers = new Map()
    consumersByWorktreeId.set(worktreeId, consumers)
  }
  consumers.set(`${consumer.owner ?? ''}::${consumer.hostId ?? ''}`, consumer)
}

export function selectEditorExternalWatchTargets(
  state: EditorExternalWatchTargetState,
  sectionTargets: readonly EditorExternalWatchTarget[] = NO_SECTION_TARGETS
): WatchedTargetsSnapshot {
  const explorerWatchView = getExplorerWatchView(state)
  const runtimeEnvironmentId = state.settings?.activeRuntimeEnvironmentId?.trim() || undefined
  const activeWorkspaceExecutionHostId = state.activeWorkspaceExecutionHostId ?? null
  // Creation publishes no tab of its own: only one published before it still consumes a watch, never the stored fallback.
  const creationShown = selectWorktreeCreationSurfaceShown(state)
  const baseInputs: readonly unknown[] = [
    sectionTargets,
    state.openFiles,
    selectWorktreesByRepo(state),
    state.repos,
    state.activeWorktreeId,
    activeWorkspaceExecutionHostId,
    runtimeEnvironmentId,
    state.rightSidebarOpen,
    creationShown,
    state.rightSidebarTab,
    state.rightSidebarEffectiveTab,
    explorerWatchView,
    state.gitStatusHugeByWorktree,
    state.sshConnectionStates,
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.lastVisitedAtByWorktreeId
  ]
  const baseChanged =
    !cachedBase ||
    !cachedBaseInputs ||
    !baseInputs.every((value, index) => cachedBaseInputs![index] === value)
  if (!baseChanged && cachedBase!.candidates.length === 0) {
    return cachedSnap
  }

  let stage = cachedBase
  if (baseChanged) {
    stage = buildBaseStage(state, sectionTargets, explorerWatchView, creationShown)
    cachedBaseInputs = baseInputs
    cachedBase = stage
  }

  let floatingPanelVisible = false
  if (stage!.candidates.length > 0) {
    const vis = readDocumentVisibilityInputs(state, stage!.wtIds)
    floatingPanelVisible = vis.floatingVisible
    if (
      !baseChanged &&
      cachedVis &&
      cachedVis.length === vis.buckets.length &&
      vis.buckets.every((value, index) => cachedVis![index] === value)
    ) {
      return cachedSnap
    }
    cachedVis = vis.buckets
  } else {
    cachedVis = null
  }

  const targetsByKey = new Map(stage!.targets)
  const unwatchedTargetKeys = new Set(stage!.unwatched)
  if (stage!.candidates.length > 0) {
    applyLocalDocumentWatchVisibility(
      state,
      stage!.candidates,
      stage!.eligible,
      floatingPanelVisible,
      targetsByKey,
      unwatchedTargetKeys
    )
  }

  const sortedEntries = Array.from(targetsByKey).sort(([left], [right]) =>
    left.localeCompare(right)
  )
  const targetsKey = sortedEntries.map(([key]) => key).join('|')
  const unwatchedTargetsKey = [...unwatchedTargetKeys].sort().join('|')
  if (
    targetsKey === cachedSnap.targetsKey &&
    unwatchedTargetsKey === cachedSnap.unwatchedTargetsKey
  ) {
    return cachedSnap
  }
  cachedSnap = {
    targets: sortedEntries.map(([, target]) => target),
    targetsKey,
    unwatchedTargetKeys,
    unwatchedTargetsKey
  }
  return cachedSnap
}

function buildBaseStage(
  state: EditorExternalWatchTargetState,
  sectionTargets: readonly EditorExternalWatchTarget[],
  explorerWatchView: ReturnType<typeof getExplorerWatchView>,
  creationShown: boolean
): BaseStage {
  const consumersByWorktreeId = new Map<string, Map<string, WatchConsumer>>()
  const unwatchedConsumersByWorktreeId = new Map<string, Map<string, WatchConsumer>>()
  const eligible = selectWatchEligibleWorkspaceIds({
    activeWorktreeId: state.activeWorktreeId,
    sourceControlWorkspaceIds: sectionTargets.map((target) => target.worktreeId),
    lastVisitedAtByWorktreeId: state.lastVisitedAtByWorktreeId,
    openFiles: state.openFiles,
    exists: (id) =>
      getIndexedWorktreesById(selectWorktreesByRepo(state), id).length > 0 ||
      selectFolderWorkspaces(state).some((workspace) => folderWorkspaceKey(workspace.id) === id)
  })
  for (const file of state.openFiles) {
    if (!isVirtualEditorFile(file)) {
      addWatchConsumer(
        eligible.has(file.worktreeId) ? consumersByWorktreeId : unwatchedConsumersByWorktreeId,
        file.worktreeId,
        getOpenFileWatchConsumer(file)
      )
    }
  }
  const activeId = state.activeWorktreeId
  const activeWt = activeId
    ? findFirstIndexedWorktree(selectWorktreesByRepo(state), activeId)
    : undefined
  const activeHost = parseExecutionHostId(activeWt?.hostId)
  const activeRepo = activeWt
    ? activeHost?.kind === 'local'
      ? (findRepoForHost(state.repos, activeWt.repoId, { hostId: activeHost.id }) ?? undefined)
      : state.repos.find((repo) => repo.id === activeWt.repoId)
    : undefined
  const scWatch =
    !!activeId &&
    !!activeRepo &&
    isGitRepoKind(activeRepo) &&
    !state.gitStatusHugeByWorktree[activeId] &&
    (!activeRepo.connectionId ||
      state.sshConnectionStates.get(activeRepo.connectionId)?.status === 'connected')
  const shownTab = state.rightSidebarEffectiveTab ?? state.rightSidebarTab
  if (
    activeId !== null &&
    state.rightSidebarOpen &&
    !(creationShown && !state.rightSidebarEffectiveTab) &&
    ((shownTab === 'explorer' && explorerWatchView === 'files') ||
      (shownTab === 'source-control' && scWatch))
  ) {
    addWatchConsumer(consumersByWorktreeId, activeId, getSidebarWatchConsumer(state, activeId))
  }
  const targets = resolveWatchTargets(state, consumersByWorktreeId)
  sectionTargets.forEach((t) => targets.set(getEditorExternalWatchTargetKey(t), t))
  const unwatched = new Set(
    [...resolveWatchTargets(state, unwatchedConsumersByWorktreeId).keys()].filter(
      (k) => !targets.has(k)
    )
  )
  const candidates = collectLocalDocumentWatchCandidates(state)
  const wtIds = [
    ...new Set(
      candidates.filter((c) => c.floating || eligible.has(c.worktreeId)).map((c) => c.worktreeId)
    )
  ]
  return { eligible, targets, unwatched, candidates, wtIds }
}

function resolveWatchTargets(
  state: EditorExternalWatchTargetState,
  consumersByWorktreeId: ReadonlyMap<string, ReadonlyMap<string, WatchConsumer>>
): Map<string, EditorExternalWatchTarget> {
  const targetsByKey = new Map<string, EditorExternalWatchTarget>()
  for (const [id, consumers] of consumersByWorktreeId) {
    for (const { owner, hostId } of consumers.values()) {
      const rows = resolveEditorExternalWatchTargetRows(state, id, hostId)
      if (!rows || (rows.connectionId === undefined && rows.folderWorkspace)) {
        continue
      }
      const { worktree, folderWorkspace, connectionId } = rows
      const target = {
        worktreeId: id,
        worktreePath: worktree?.path ?? folderWorkspace!.folderPath,
        connectionId: connectionId ?? undefined,
        runtimeEnvironmentId: owner,
        ...(canWatchLocalWindowsWslAliases({
          worktreePath: worktree?.path ?? folderWorkspace!.folderPath,
          runtimeEnvironmentId: owner,
          ...rows
        })
          ? { allowLocalWindowsWslAliases: true as const }
          : {})
      }
      targetsByKey.set(getEditorExternalWatchTargetKey(target), target)
    }
  }
  return targetsByKey
}
