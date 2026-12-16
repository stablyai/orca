import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { resolveOwnerOrLocal } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { findPerforceProjectRow } from '@/lib/perforce-project-row'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo, isPerforceRepo } from '../../../shared/repository/repo-kind'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import type { RuntimeGitContext } from '../runtime/source-control/git/runtime-git-client-context'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { isPerforceWorkspaceForFiles } from './perforce-workspace-detection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type {
  PerforceProjectTarget,
  PerforceWorkspaceTarget
} from '../runtime/runtime-perforce-client'

/** What a Perforce request carries from Settings: Perforce's own, and the agent choices descriptions use. */
type PerforceTargetSettings = Partial<
  Pick<GlobalSettings, 'perforce' | 'agentCmdOverrides' | 'defaultTuiAgent'>
>

function buildTarget(
  worktreeId: string,
  worktreePath: string,
  connectionId: string | null | undefined,
  environmentId: string | null,
  settings: PerforceTargetSettings
): PerforceWorkspaceTarget {
  return {
    target: environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
    settings,
    worktreeId,
    worktreePath,
    ...(connectionId ? { connectionId } : {})
  }
}

/** The Perforce target of `worktree`, routed by the row's own host so a same-id twin elsewhere is never used. */
export function perforceTargetForWorktreeRow(
  worktree: Pick<Worktree, 'id' | 'path' | 'hostId'>,
  connectionId: string | null | undefined
): PerforceWorkspaceTarget {
  const state = useAppStore.getState()
  return buildTarget(
    worktree.id,
    worktree.path,
    connectionId,
    runtimeEnvironmentIdOfRow(state, worktree),
    {
      perforce: state.settings?.perforce,
      agentCmdOverrides: state.settings?.agentCmdOverrides,
      defaultTuiAgent: state.settings?.defaultTuiAgent
    }
  )
}

/**
 * The SSH target of the worktree's own project row, never of a same-id project on another host; an
 * SSH project may name its host only in `executionHostId`.
 */
export function usePerforceRepoConnectionId(
  worktree: Pick<Worktree, 'repoId' | 'hostId'> | null | undefined
): string | undefined {
  return useAppStoreKey('repos', (repos) => {
    const hostId = worktree?.hostId ?? LOCAL_EXECUTION_HOST_ID
    const repo = worktree
      ? repos.find((candidate) => repoMatchesHostIdentity(candidate, worktree.repoId, hostId))
      : undefined
    return (repo && getRepoSshConnectionId(repo)) ?? undefined
  })
}

/**
 * Same as `perforceTargetForWorktreeRow`, kept stable across renders while its inputs are. Pass the
 * row's `hostId` whenever there is a row: without it a same-id twin on another host routes here.
 */
export function usePerforceWorkspaceTarget(
  worktreeId: string | null | undefined,
  worktreePath: string | null | undefined,
  connectionId: string | null | undefined,
  hostId?: ExecutionHostId
): PerforceWorkspaceTarget | null {
  const environmentId = useAppStoreFields(workspaceOwnerKeys, (s) =>
    worktreeId ? runtimeEnvironmentIdOfRow(s, { id: worktreeId, hostId }) : null
  )
  const perforce = useAppStoreKey('settings', (settings) => settings?.perforce)
  const agentCmdOverrides = useAppStoreKey('settings', (settings) => settings?.agentCmdOverrides)
  const defaultTuiAgent = useAppStoreKey('settings', (settings) => settings?.defaultTuiAgent)
  return useMemo(
    () =>
      worktreeId && worktreePath
        ? buildTarget(worktreeId, worktreePath, connectionId, environmentId, {
            perforce,
            agentCmdOverrides,
            defaultTuiAgent
          })
        : null,
    [
      worktreeId,
      worktreePath,
      connectionId,
      environmentId,
      perforce,
      agentCmdOverrides,
      defaultTuiAgent
    ]
  )
}

/** The Perforce folder project `repoId` (on `hostId` when ids repeat across hosts), routed to its owner. */
export function perforceProjectTarget(
  repoId: string,
  hostId?: ExecutionHostId | null
): PerforceProjectTarget {
  const state = useAppStore.getState()
  return {
    // Why: twin rows share `repoId`, so only `hostId` can name the runtime that owns this one.
    target: (hostId ? ipcOrRuntimeTargetForHostId(hostId) : null) ??
      runtimeTargetForRepoOwner(state, repoId) ?? { kind: 'local' },
    settings: {
      perforce: state.settings?.perforce,
      agentCmdOverrides: state.settings?.agentCmdOverrides,
      defaultTuiAgent: state.settings?.defaultTuiAgent
    },
    repoId,
    ...(hostId ? { hostId } : {})
  }
}

type FileWorkspace = {
  worktreeId: string
  worktreePath: string
  connectionId: string | null | undefined
  environmentId: string | null
  repo: Repo | null
}

/** The paired server that owns this row, or null for this app; the row's host tells twins apart. */
function runtimeEnvironmentIdOfRow(
  state: WorktreeRuntimeOwnerState,
  worktree: Pick<Worktree, 'id' | 'hostId'>
): string | null {
  const match = resolveOwnerOrLocal(state, {
    workspaceId: worktree.id,
    ...(worktree.hostId ? { hostId: worktree.hostId } : {})
  })
  return match.kind === 'resolved' && match.owner.endpoint.kind === 'environment'
    ? match.owner.endpoint.environmentId
    : null
}

function folderRepoOf(state: AppState, worktree: Pick<Worktree, 'repoId' | 'hostId'>) {
  const repo = findPerforceProjectRow(
    state.repos,
    worktree.repoId,
    worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
  )
  return repo && isFolderRepo(repo) ? repo : null
}

/** The host a save context writes on when its transport names one; this computer and WSL look alike. */
function contextHostId(context: RuntimeGitContext): ExecutionHostId | undefined {
  if (context.target.kind === 'environment') {
    return toRuntimeExecutionHostId(context.target.environmentId)
  }
  return context.connectionId ? toSshExecutionHostId(context.connectionId) : undefined
}

/** Whether `worktree` of `repo` lives where the save writes: the same paired server and SSH target. */
function onSaveHost(
  state: AppState,
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  repo: Repo | null,
  environmentId: string | null,
  connectionId: string | null | undefined
): boolean {
  return (
    runtimeEnvironmentIdOfRow(state, worktree) === environmentId &&
    (repo?.connectionId ?? null) === (connectionId ?? null)
  )
}

/**
 * The workspace a file operation runs in: `context`'s own when it holds the file, else a known
 * Perforce workspace on the same host that does (a file opened from another workspace's terminal, say).
 */
function workspaceOfFile(
  state: AppState,
  context: RuntimeGitContext,
  absolutePath: string | undefined
): FileWorkspace | null {
  const hostId = contextHostId(context)
  const environmentId = context.target.kind === 'environment' ? context.target.environmentId : null
  const row = context.worktreeId
    ? state.getKnownWorktreeById(context.worktreeId, hostId)
    : undefined
  // Why: a same-id twin on another host must not lend its root or project to a save made here.
  const own =
    row && onSaveHost(state, row, folderRepoOf(state, row), environmentId, context.connectionId)
      ? row
      : undefined
  const ownPath = own?.path ?? context.worktreePath
  if (
    context.worktreeId &&
    ownPath &&
    (!absolutePath || relativePathInsideRoot(ownPath, absolutePath) !== null)
  ) {
    return {
      worktreeId: context.worktreeId,
      worktreePath: ownPath,
      connectionId: context.connectionId,
      environmentId,
      repo: own
        ? folderRepoOf(state, own)
        : folderRepoOf(state, { repoId: getRepoIdFromWorktreeId(context.worktreeId), hostId })
    }
  }
  if (!absolutePath) {
    return null
  }
  let best: FileWorkspace | null = null
  for (const worktree of Object.values(selectWorktreesByRepo(state) ?? {}).flat()) {
    const repo = folderRepoOf(state, worktree)
    if (
      !repo ||
      !isPerforceRepo(repo) ||
      relativePathInsideRoot(worktree.path, absolutePath) === null ||
      (best && best.worktreePath.length >= worktree.path.length)
    ) {
      continue
    }
    // Why: the save writes on the context's host, so checking out a same-path file elsewhere is wrong.
    if (!onSaveHost(state, worktree, repo, environmentId, context.connectionId)) {
      continue
    }
    best = {
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      connectionId: repo.connectionId,
      environmentId,
      repo
    }
  }
  return best
}

/**
 * The Perforce target for a save or diff of `absolutePath` (or of a file in `context`'s workspace),
 * routed to the host that owns it; null when no Perforce workspace holds the file. A folder project
 * not yet marked Perforce is detected here, so a save made before the sidebar's check still works.
 */
/** The Perforce target a file could belong to, without asking p4; null when it can't be Perforce. */
export function perforceCandidateForFile(
  context: RuntimeGitContext,
  absolutePath?: string
): { target: PerforceWorkspaceTarget; confirmed: boolean } | null {
  const state = useAppStore.getState()
  const workspace = workspaceOfFile(state, context, absolutePath)
  if (!workspace?.repo) {
    return null
  }
  const target = buildTarget(
    workspace.worktreeId,
    workspace.worktreePath,
    workspace.connectionId,
    workspace.environmentId,
    {
      perforce: state.settings?.perforce,
      agentCmdOverrides: state.settings?.agentCmdOverrides,
      defaultTuiAgent: state.settings?.defaultTuiAgent
    }
  )
  return { target, confirmed: isPerforceRepo(workspace.repo) }
}

export async function perforceTargetForFile(
  context: RuntimeGitContext,
  absolutePath?: string
): Promise<PerforceWorkspaceTarget | null> {
  const candidate = perforceCandidateForFile(context, absolutePath)
  if (!candidate) {
    return null
  }
  if (candidate.confirmed) {
    return candidate.target
  }
  return (await isPerforceWorkspaceForFiles(candidate.target)) ? candidate.target : null
}
