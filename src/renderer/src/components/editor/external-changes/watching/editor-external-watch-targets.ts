import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { isLocalWindowsDesktopClient } from '@/app-shell/chrome/desktop-window-chrome'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isMacProtectedWatchRoot } from '@/app-shell/platform/passive-macos-app-data-access'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import {
  canWatchLocalWindowsWslAliases,
  resolveEditorExternalWatchTargetRows
} from './editor-external-watch-target-rows'
import { selectWatchEligibleWorkspaceIds } from './editor-external-watch-scope'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

export type EditorExternalWatchTarget = {
  worktreeId: string
  worktreePath: string
  connectionId: string | undefined
  runtimeEnvironmentId: string | null
  allowLocalWindowsWslAliases?: true
}

export type EditorExternalWatchTargetState = Pick<
  AppState,
  | 'openFiles'
  | 'worktreesByRepo'
  | 'repos'
  | 'activeWorktreeId'
  | 'settings'
  | 'rightSidebarOpen'
  | 'rightSidebarTab'
  | 'rightSidebarExplorerView'
  | 'gitStatusHugeByWorktree'
  | 'sshConnectionStates'
  | 'folderWorkspaces'
  | 'projectGroups'
> &
  Partial<
    Pick<
      AppState,
      | 'activeWorkspaceExecutionHostId'
      | 'rightSidebarEffectiveTab'
      | 'lastVisitedAtByWorktreeId'
      | 'fileSearchStateByWorktree'
    >
  >

type WatchedTargetsSnapshot = {
  targets: EditorExternalWatchTarget[]
  targetsKey: string
  /** Keys of open-tab targets the background trim left unwatched; a later add of one must re-read its tabs. */
  unwatchedTargetKeys: ReadonlySet<string>
  unwatchedTargetsKey: string
}

const NO_SECTION_TARGETS: readonly EditorExternalWatchTarget[] = []
let cachedSectionTargets = NO_SECTION_TARGETS
let cachedOpenFiles: AppState['openFiles'] | null = null
let cachedWorktreesByRepo: AppState['worktreesByRepo'] | null = null
let cachedRepos: AppState['repos'] | null = null
let cachedActiveWorktreeId: string | null = null
let cachedActiveWorkspaceExecutionHostId: AppState['activeWorkspaceExecutionHostId'] = null
let cachedRuntimeEnvironmentId: string | undefined
let cachedRightSidebarOpen: boolean | null = null
let cachedRightSidebarTab: AppState['rightSidebarTab'] | null = null
let cachedRightSidebarEffectiveTab: AppState['rightSidebarEffectiveTab'] | undefined
let cachedRightSidebarExplorerView: AppState['rightSidebarExplorerView'] | null = null
let cachedGitStatusHugeByWorktree: AppState['gitStatusHugeByWorktree'] | null = null
let cachedSshConnectionStates: AppState['sshConnectionStates'] | null = null
let cachedFolderWorkspaces: AppState['folderWorkspaces'] | null = null
let cachedProjectGroups: AppState['projectGroups'] | null = null
let cachedLastVisitedAtByWorktreeId: AppState['lastVisitedAtByWorktreeId'] | undefined
let cachedWatchedTargetsSnapshot: WatchedTargetsSnapshot = {
  targets: [],
  targetsKey: '',
  unwatchedTargetKeys: new Set(),
  unwatchedTargetsKey: ''
}

export function getEditorExternalWatchTargetKey(target: EditorExternalWatchTarget): string {
  // Include connectionId so hydrated SSH metadata replaces temporary local placeholder watch.
  return `${target.worktreeId}::${target.worktreePath}::${target.connectionId ?? 'local'}::${target.runtimeEnvironmentId ?? 'client'}::${target.allowLocalWindowsWslAliases === true ? 'wsl-aliases' : 'literal'}`
}

export function getOpenFileRuntimeOwner(
  file: Pick<OpenFile, 'runtimeEnvironmentId'>
): string | null {
  return file.runtimeEnvironmentId?.trim() || null
}

export function getLocalWindowsWslAliasOption(
  target: Pick<EditorExternalWatchTarget, 'allowLocalWindowsWslAliases'>
): Pick<EditorExternalWatchTarget, 'allowLocalWindowsWslAliases'> {
  return isLocalWindowsDesktopClient() && target.allowLocalWindowsWslAliases === true
    ? { allowLocalWindowsWslAliases: true }
    : {}
}

type WatchConsumer = { owner: string | null; hostId: ExecutionHostId | null }

/** The host an open file was opened on; never the current selection, which may name another host's same-id workspace. */
function getOpenFileWatchConsumer(
  file: Pick<OpenFile, 'externalSshTargetId' | 'operationProvenance' | 'runtimeEnvironmentId'>
): WatchConsumer {
  const owner = getOpenFileRuntimeOwner(file)
  const capturedHostId = file.operationProvenance?.generation.route.executionHostId
  return {
    owner,
    hostId:
      capturedHostId ??
      (file.externalSshTargetId
        ? toSshExecutionHostId(file.externalSshTargetId)
        : owner
          ? toRuntimeExecutionHostId(owner)
          : null)
  }
}

function getSidebarWatchConsumer(
  state: EditorExternalWatchTargetState,
  worktreeId: string
): WatchConsumer {
  // Why: sidebar watcher must follow the selected worktree's host owner, not the host currently focused in the UI.
  const owner = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  if (owner) {
    return { owner, hostId: toRuntimeExecutionHostId(owner) }
  }
  const selectedHost = parseExecutionHostId(state.activeWorkspaceExecutionHostId)
  return { owner, hostId: selectedHost && selectedHost.kind !== 'runtime' ? selectedHost.id : null }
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

/**
 * The Explorer view the watch follows. A Files search keeps the watch, except on a positively local
 * macOS app-data store root, or while the host is unresolved, where it fails closed as before.
 */
function getExplorerWatchView(
  state: EditorExternalWatchTargetState
): AppState['rightSidebarExplorerView'] {
  const activeWorktreeId = state.activeWorktreeId
  if (!activeWorktreeId || state.fileSearchStateByWorktree?.[activeWorktreeId]?.active !== true) {
    return state.rightSidebarExplorerView
  }
  const consumer = getSidebarWatchConsumer(state, activeWorktreeId)
  const rows = resolveEditorExternalWatchTargetRows(state, activeWorktreeId, consumer.hostId)
  if (!rows || rows.connectionId === undefined) {
    return 'search'
  }
  // A selected local workspace reports 'local'; FileExplorer classifies it local too.
  const isLocalHost =
    consumer.owner === null &&
    (consumer.hostId === null || consumer.hostId === LOCAL_EXECUTION_HOST_ID) &&
    rows.connectionId === null
  const workspacePath = rows.worktree?.path ?? rows.folderWorkspace?.folderPath ?? null
  // Any store segment on a local Mac is deliberate: a false positive only restores dropping the watch.
  return isMacProtectedWatchRoot(workspacePath, isLocalHost)
    ? 'search'
    : state.rightSidebarExplorerView
}

export function selectEditorExternalWatchTargets(
  state: EditorExternalWatchTargetState,
  sectionTargets: readonly EditorExternalWatchTarget[] = NO_SECTION_TARGETS
): WatchedTargetsSnapshot {
  const explorerWatchView = getExplorerWatchView(state)
  const runtimeEnvironmentId = state.settings?.activeRuntimeEnvironmentId?.trim() || undefined
  const activeWorkspaceExecutionHostId = state.activeWorkspaceExecutionHostId ?? null
  if (
    cachedSectionTargets === sectionTargets &&
    cachedOpenFiles === state.openFiles &&
    cachedWorktreesByRepo === selectWorktreesByRepo(state) &&
    cachedRepos === state.repos &&
    cachedActiveWorktreeId === state.activeWorktreeId &&
    cachedActiveWorkspaceExecutionHostId === activeWorkspaceExecutionHostId &&
    cachedRuntimeEnvironmentId === runtimeEnvironmentId &&
    cachedRightSidebarOpen === state.rightSidebarOpen &&
    cachedRightSidebarTab === state.rightSidebarTab &&
    cachedRightSidebarEffectiveTab === state.rightSidebarEffectiveTab &&
    cachedRightSidebarExplorerView === explorerWatchView &&
    cachedGitStatusHugeByWorktree === state.gitStatusHugeByWorktree &&
    cachedSshConnectionStates === state.sshConnectionStates &&
    cachedFolderWorkspaces === selectFolderWorkspaces(state) &&
    cachedProjectGroups === state.projectGroups &&
    cachedLastVisitedAtByWorktreeId === state.lastVisitedAtByWorktreeId
  ) {
    return cachedWatchedTargetsSnapshot
  }

  const consumersByWorktreeId = new Map<string, Map<string, WatchConsumer>>()
  const unwatchedConsumersByWorktreeId = new Map<string, Map<string, WatchConsumer>>()
  const watchEligibleIds = selectWatchEligibleWorkspaceIds({
    activeWorktreeId: state.activeWorktreeId,
    sourceControlWorkspaceIds: sectionTargets.map((target) => target.worktreeId),
    lastVisitedAtByWorktreeId: state.lastVisitedAtByWorktreeId,
    openFiles: state.openFiles,
    exists: (id) =>
      getIndexedWorktreesById(selectWorktreesByRepo(state), id).length > 0 ||
      selectFolderWorkspaces(state).some((workspace) => folderWorkspaceKey(workspace.id) === id)
  })
  // Key watchers by workspace and execution host, matching reads/saves: same id may be open locally, over SSH and in a runtime.
  for (const file of state.openFiles) {
    // Why: a virtual tab (CI details, chat visual) has no file in the workspace to watch.
    if (isVirtualEditorFile(file)) {
      continue
    }
    // Why: background workspaces drop their native watch; switching back re-verifies their tabs against disk.
    const consumers = watchEligibleIds.has(file.worktreeId)
      ? consumersByWorktreeId
      : unwatchedConsumersByWorktreeId
    addWatchConsumer(consumers, file.worktreeId, getOpenFileWatchConsumer(file))
  }
  const activeWorktreeId = state.activeWorktreeId
  const activeWorktree = activeWorktreeId
    ? findFirstIndexedWorktree(selectWorktreesByRepo(state), activeWorktreeId)
    : undefined
  const activeWorktreeHost = parseExecutionHostId(activeWorktree?.hostId)
  const activeRepo = activeWorktree
    ? activeWorktreeHost?.kind === 'local'
      ? (findRepoForHost(state.repos, activeWorktree.repoId, {
          hostId: activeWorktreeHost.id
        }) ?? undefined)
      : state.repos.find((repo) => repo.id === activeWorktree.repoId)
    : undefined
  const sourceControlCanConsumeWatch =
    !!activeWorktreeId &&
    !!activeRepo &&
    isGitRepoKind(activeRepo) &&
    !state.gitStatusHugeByWorktree[activeWorktreeId] &&
    (!activeRepo.connectionId ||
      state.sshConnectionStates.get(activeRepo.connectionId)?.status === 'connected')
  // Why: the stored tab can be hidden for this workspace (Source Control on a folder) while Explorer renders as the fallback.
  const shownRightSidebarTab = state.rightSidebarEffectiveTab ?? state.rightSidebarTab
  const activeWorktreeNeedsSidebarWatch =
    activeWorktreeId !== null &&
    state.rightSidebarOpen &&
    ((shownRightSidebarTab === 'explorer' && explorerWatchView === 'files') ||
      (shownRightSidebarTab === 'source-control' && sourceControlCanConsumeWatch))
  if (activeWorktreeNeedsSidebarWatch) {
    // Why: this app-level watcher owns Explorer/Source-Control subscriptions so downstream consumers don't fight over watch/unwatch IPC.
    addWatchConsumer(
      consumersByWorktreeId,
      activeWorktreeId,
      getSidebarWatchConsumer(state, activeWorktreeId)
    )
  }

  const targetsByKey = resolveWatchTargets(state, consumersByWorktreeId)
  for (const target of sectionTargets) {
    targetsByKey.set(getEditorExternalWatchTargetKey(target), target)
  }
  const unwatchedTargetKeys = new Set(
    [...resolveWatchTargets(state, unwatchedConsumersByWorktreeId).keys()].filter(
      (key) => !targetsByKey.has(key)
    )
  )

  // Why: consumers on one host (an unqualified legacy tab and its captured sibling) collapse to one watch.
  const sortedEntries = Array.from(targetsByKey).sort(([left], [right]) =>
    left.localeCompare(right)
  )
  const nextTargets = sortedEntries.map(([, target]) => target)
  const targetsKey = sortedEntries.map(([key]) => key).join('|')
  const unwatchedTargetsKey = [...unwatchedTargetKeys].sort().join('|')
  cachedSectionTargets = sectionTargets
  cachedOpenFiles = state.openFiles
  cachedWorktreesByRepo = selectWorktreesByRepo(state)
  cachedRepos = state.repos
  cachedActiveWorktreeId = state.activeWorktreeId
  cachedActiveWorkspaceExecutionHostId = activeWorkspaceExecutionHostId
  cachedRuntimeEnvironmentId = runtimeEnvironmentId
  cachedRightSidebarOpen = state.rightSidebarOpen
  cachedRightSidebarTab = state.rightSidebarTab
  cachedRightSidebarEffectiveTab = state.rightSidebarEffectiveTab
  cachedRightSidebarExplorerView = explorerWatchView
  cachedGitStatusHugeByWorktree = state.gitStatusHugeByWorktree
  cachedSshConnectionStates = state.sshConnectionStates
  cachedFolderWorkspaces = selectFolderWorkspaces(state)
  cachedProjectGroups = state.projectGroups
  cachedLastVisitedAtByWorktreeId = state.lastVisitedAtByWorktreeId

  if (
    targetsKey === cachedWatchedTargetsSnapshot.targetsKey &&
    unwatchedTargetsKey === cachedWatchedTargetsSnapshot.unwatchedTargetsKey
  ) {
    return cachedWatchedTargetsSnapshot
  }

  cachedWatchedTargetsSnapshot = {
    targets: nextTargets,
    targetsKey,
    unwatchedTargetKeys,
    unwatchedTargetsKey
  }
  return cachedWatchedTargetsSnapshot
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
