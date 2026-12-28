import type { OptionalStorePartsPick } from '../../persistence/loading-store/store-parts'
import { access } from 'node:fs/promises'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId, isFolderWorkspaceInstanceId } from '../../../shared/worktree/id'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename'
import type { FirstWorkRetryDeps } from './first-work-rename-retry'
import type { FirstWorkDismissDeps } from './first-work-rename-dismiss'
import { rememberBranchRenameFailureOutput } from './branch-rename-failure-output'
import { renameWorktreeFolderOnFirstWork } from './first-work-folder-rename'
import { firstWorkGenerationRuntime, localFolderProject } from './first-work-generation-runtime'
import { moveWorktree } from '../../git/worktrees/movement/worktree-move'
import {
  isWslMoveFolderWorkspaceBlocked,
  isWslMoveRepoBlocked
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { resolveWorktreeMetaOwner } from '../../persistence/host-qualified-worktree-meta'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'

const ENABLE_FIRST_WORK_FOLDER_RENAME = false

function localRenameMetadata(store: Parameters<typeof firstWorkRenameDeps>[0]) {
  return (id: string) => {
    if (isFolderWorkspaceInstanceId(id) && store.peekWorktreeMetaForHost) {
      return store.peekWorktreeMetaForHost(id, LOCAL_EXECUTION_HOST_ID)
    }
    const row = store.getWorktreeMetaForHost?.(id, LOCAL_EXECUTION_HOST_ID)
    return isFolderWorkspaceInstanceId(id) && store.getWorktreeMetaForHost
      ? row
      : (row ?? store.getWorktreeMeta(id))
  }
}

function folderRenameHooks(
  store: Parameters<typeof firstWorkRenameDeps>[0],
  runtime: Parameters<typeof firstWorkRenameDeps>[1],
  localMeta: ReturnType<typeof localRenameMetadata>
) {
  const getFolderProject = (id: string) => localFolderProject(store, id)
  return {
    getFolderProject,
    getFolderRenameMeta: (id) => (isFolderWorkspaceInstanceId(id) ? localMeta(id) : undefined),
    setFolderRenameSource: (id, folderRenameSource) => {
      const project = getFolderProject(id)
      const meta = localMeta(id)
      if (!project || isWslMoveRepoBlocked(project) || !meta?.pendingFirstAgentMessageRename) {
        return
      }
      const target = hostWorktreeTarget({ id, hostId: LOCAL_EXECUTION_HOST_ID })
      if (folderRenameSource?.historyUnavailable && meta.firstAgentMessageRenameError) {
        store.setWorktreeMeta(target, { folderRenameSource, firstAgentMessageRenameError: null })
        rememberBranchRenameFailureOutput(id, null)
        runtime.parts.events.notifyBranchRenamed(project.id)
      } else {
        store.setWorktreeMeta(target, { folderRenameSource })
      }
    },
    resumeFolderRename: async (id, incarnation) => {
      const { resumeFolderRename } = await import('./first-work-rename-retry')
      return resumeFolderRename(id, incarnation, firstWorkRetryDeps(store, runtime))
    },
    resolveWorktreeIdForTab: (tabId, hint, allowScan = true) => {
      const live = runtime.parts?.records.windowTabs.get(tabId)?.worktreeId
      const sessions = store.parts!.sessions!
      if (live) {
        return live
      }
      const tabs = hint && sessions.getWorkspaceSession!().tabsByWorktree?.[hint]
      if (hint && Array.isArray(tabs) && tabs.some((tab) => tab.id === tabId)) {
        return hint
      }
      return allowScan ? sessions.getWorktreeIdForTab!(tabId) : undefined
    }
  } satisfies Partial<FirstWorkBranchRenameDeps>
}

export function firstWorkRenameDeps(
  store: Pick<
    RuntimeStore,
    | 'getSettings'
    | 'getRepo'
    | 'getRepoForHost'
    | 'getRepos'
    | 'getWorktreeMeta'
    | 'setWorktreeMeta'
    | 'getFolderWorkspace'
    | 'updateFolderWorkspace'
  > &
    Partial<
      Pick<
        Store,
        | 'getWorktreeMetaForHost'
        | 'peekWorktreeMetaForHost'
        | 'getProjects'
        | 'getProjectGroups'
        | 'getFolderWorkspaces'
      >
    > &
    OptionalStorePartsPick<{
      metadata: 'migrateWorktreeIdentity'
      sessions: 'getWorkspaceSession' | 'getWorktreeIdForTab'
    }>,
  runtime: Pick<
    OrcaRuntimeService,
    'getCommitMessageAgentEnvironmentResolvers' | 'openAgentSessionRecordStore' | 'parts'
  >
): FirstWorkBranchRenameDeps {
  const localMeta = localRenameMetadata(store)
  const folder = folderRenameHooks(store, runtime, localMeta)
  const { getFolderProject } = folder
  const folderProjectPath = (id: string) => {
    const project = getFolderProject(id)
    return project ? (localMeta(id)?.taskFolderRoot ?? project.path) : undefined
  }
  const titleMeta = (id: string) =>
    isFolderWorkspaceInstanceId(id) ? localMeta(id) : store.getWorktreeMeta(id)
  const titleTarget = (id: string) =>
    isFolderWorkspaceInstanceId(id)
      ? getFolderProject(id) && hostWorktreeTarget({ id, hostId: LOCAL_EXECUTION_HOST_ID })
      : resolveWorktreeMetaOwner(store, id)
  const isAutoNameDismissed = (worktreeId: string): boolean => {
    if (isFolderWorkspaceInstanceId(worktreeId)) {
      return localMeta(worktreeId)?.pendingFirstAgentMessageRename !== true
    }
    const scope = parseWorkspaceKey(worktreeId)
    return scope?.type === 'folder'
      ? store.getFolderWorkspace!(scope.folderWorkspaceId)?.pendingFirstAgentMessageRename === false
      : localMeta(worktreeId)?.branchNameIsUserChosen === true
  }
  return {
    readIncarnation: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder') {
        const folder = store.getFolderWorkspace!(scope.folderWorkspaceId)
        return folder ? `${worktreeId}\u0000${folder.createdAt}` : null
      }
      const instance = isFolderWorkspaceInstanceId(worktreeId)
      if (instance && !getFolderProject(worktreeId)) {
        return null
      }
      const meta = localMeta(worktreeId)
      return meta
        ? [
            worktreeId,
            meta.createdAt ?? '',
            meta.orcaCreatedAt ?? '',
            meta.orcaCreationSource ?? '',
            instance ? meta.instanceId : ''
          ].join('\u0000')
        : null
    },
    ...folder,
    getSettings: () => store.getSettings(),
    getRepo: (repoId) => store.getRepo(repoId),
    getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers(),
    getGenerationRuntime: (worktreeId) => firstWorkGenerationRuntime(store, worktreeId),
    getCurrentDisplayName: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      return scope?.type === 'folder'
        ? store.getFolderWorkspace!(scope.folderWorkspaceId)?.name
        : titleMeta(worktreeId)?.displayName
    },
    getFolderWorkspacePath: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      return scope?.type === 'folder'
        ? store.getFolderWorkspace!(scope.folderWorkspaceId)?.folderPath
        : folderProjectPath(worktreeId)
    },
    isFolderWorkspaceWslMoveBlocked: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      const folder =
        scope?.type === 'folder' ? store.getFolderWorkspace!(scope.folderWorkspaceId) : undefined
      return !!folder && isWslMoveFolderWorkspaceBlocked(folder)
    },
    isPendingFirstAgentMessageRename: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      return scope?.type === 'folder'
        ? store.getFolderWorkspace!(scope.folderWorkspaceId)?.pendingFirstAgentMessageRename ===
            true
        : titleMeta(worktreeId)?.pendingFirstAgentMessageRename === true
    },
    canRenameOrcaCreatedBranch: (worktreeId) => {
      const meta = localMeta(worktreeId)
      // A creature-like name alone cannot prove Orca owns the branch.
      return (
        !!meta?.orcaCreationSource &&
        meta.preserveBranchOnDelete !== true &&
        meta.branchNameIsUserChosen !== true
      )
    },
    setDisplayName: (worktreeId, displayName) => {
      rememberBranchRenameFailureOutput(worktreeId, null)
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder') {
        store.updateFolderWorkspace!(scope.folderWorkspaceId, {
          name: displayName,
          pendingFirstAgentMessageRename: false,
          firstAgentMessageRenameError: null
        })
        runtime.parts.events.notifyFolderWorkspaceChanged()
        return
      }
      const target = titleTarget(worktreeId)
      if (!target) {
        return
      }
      store.setWorktreeMeta(target, {
        displayName,
        // Pin the generated title across branch renames and catalog refreshes.
        displayNameIsPinned: true,
        pendingFirstAgentMessageRename: false,
        firstAgentMessageRenameError: null
      })
    },
    getTaskFolder: (worktreeId) => {
      const meta = localMeta(worktreeId)
      return meta?.taskFolderRoot && meta.taskFolderMembers
        ? { root: meta.taskFolderRoot, members: meta.taskFolderMembers }
        : undefined
    },
    // Renames run on this host only, so write this host's row.
    setTaskFolderMembers: (worktreeId, taskFolderMembers) => {
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }),
        { taskFolderMembers }
      )
    },
    renameWorktreeFolder: ENABLE_FIRST_WORK_FOLDER_RENAME
      ? (worktreeId, newLeaf) =>
          renameWorktreeFolderOnFirstWork(worktreeId, newLeaf, {
            getRepo: (repoId) => store.getRepo(repoId),
            getSettings: () => store.getSettings(),
            migrateWorktreeIdentity: (target, newId) =>
              store.parts!.metadata!.migrateWorktreeIdentity!(target, newId),
            notifyWorktreeRenamed: (repoId, oldId, newId) =>
              runtime.parts.tabEdits.notifyWorktreeFolderRenamed(repoId, oldId, newId),
            pathExists: (candidate) =>
              access(candidate).then(
                () => true,
                () => false
              ),
            moveWorktree
          })
      : undefined,
    setRenameError: (worktreeId, error, failureOutput) => {
      // A dismissed workspace keeps its name; a late attempt must not bring the error back.
      if (error !== null && isAutoNameDismissed(worktreeId)) {
        return
      }
      // Refresh diagnostics before deduping; repeated text can come from a new run.
      rememberBranchRenameFailureOutput(worktreeId, error === null ? null : failureOutput)
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder') {
        const current = store.getFolderWorkspace!(
          scope.folderWorkspaceId
        )?.firstAgentMessageRenameError
        if ((current ?? null) === (error ?? null)) {
          return
        }
        store.updateFolderWorkspace!(scope.folderWorkspaceId, {
          firstAgentMessageRenameError: error
        })
        runtime.parts.events.notifyFolderWorkspaceChanged()
        return
      }
      const current = titleMeta(worktreeId)?.firstAgentMessageRenameError
      if ((current ?? null) === (error ?? null)) {
        return
      }
      const target = titleTarget(worktreeId)
      if (!target) {
        return
      }
      store.setWorktreeMeta(target, { firstAgentMessageRenameError: error })
      runtime.parts.events.notifyBranchRenamed(getRepoIdFromWorktreeId(worktreeId))
    },
    onRenamed: (repoIdOrWorktreeId) => {
      if (parseWorkspaceKey(repoIdOrWorktreeId)?.type === 'folder') {
        runtime.parts.events.notifyFolderWorkspaceChanged()
        return
      }
      runtime.parts.events.notifyBranchRenamed(repoIdOrWorktreeId)
    }
  }
}

export function firstWorkDismissDeps(
  store: Parameters<typeof firstWorkRenameDeps>[0],
  runtime: Parameters<typeof firstWorkRenameDeps>[1]
): FirstWorkDismissDeps {
  // Only this host's row counts: a same-id row from another host must not stand in for it.
  const localMeta = (worktreeId: string) =>
    store.getWorktreeMetaForHost
      ? store.getWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
      : store.getWorktreeMeta(worktreeId)
  return {
    readIncarnation: firstWorkRenameDeps(store, runtime).readIncarnation,
    keepCurrentName: (worktreeId) => {
      const project = localFolderProject(store, worktreeId)
      if (project && isWslMoveRepoBlocked(project)) {
        return false
      }
      rememberBranchRenameFailureOutput(worktreeId, null)
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder') {
        if (!store.getFolderWorkspace!(scope.folderWorkspaceId)) {
          return false
        }
        store.updateFolderWorkspace!(scope.folderWorkspaceId, {
          pendingFirstAgentMessageRename: false,
          firstAgentMessageRenameError: null
        })
        runtime.parts.events.notifyFolderWorkspaceChanged()
        return true
      }
      if (!localMeta(worktreeId)) {
        return false
      }
      // This host's own row, as auto-naming reads it; a same-id repo on another host must not hide it.
      // The same mark an in-app branch switch leaves: first-work naming must not rename this branch.
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: worktreeId, hostId: LOCAL_EXECUTION_HOST_ID }),
        {
          branchNameIsUserChosen: true,
          pendingFirstAgentMessageRename: false,
          firstAgentMessageRenameError: null
        }
      )
      runtime.parts.events.notifyBranchRenamed(getRepoIdFromWorktreeId(worktreeId))
      return true
    }
  }
}

export function firstWorkRetryDeps(
  store: Parameters<typeof firstWorkRenameDeps>[0],
  runtime: Parameters<typeof firstWorkRenameDeps>[1]
): FirstWorkRetryDeps {
  const localMeta = localRenameMetadata(store)
  return {
    ...firstWorkRenameDeps(store, runtime),
    getWorkspaceCreatedAt: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder') {
        return store.getFolderWorkspace!(scope.folderWorkspaceId)?.createdAt
      }
      const meta = localMeta(worktreeId)
      return meta?.createdAt ?? meta?.orcaCreatedAt
    },
    getBaseRef: (worktreeId) => localMeta(worktreeId)?.baseRef,
    getCreatedWithAgent: (worktreeId) => {
      const scope = parseWorkspaceKey(worktreeId)
      return scope?.type === 'folder'
        ? store.getFolderWorkspace!(scope.folderWorkspaceId)?.createdWithAgent
        : localMeta(worktreeId)?.createdWithAgent
    },
    nativeReads: (id) => ({
      listSessions: () =>
        runtime.parts.chats.workspaceChatRecords.ofWorkspace(id, localFolderProject(store, id)),
      readFirst: async (sessionId, sinceMs) =>
        (await runtime.openAgentSessionRecordStore()).firstSubmittedUserPrompt(sessionId, sinceMs)
    })
  }
}
