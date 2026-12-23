import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { getResourceExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '../../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../../shared/repository/repo-types'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import type { NativeChatForkHostInput } from './native-chat-fork-window-choices'

/** This computer and every paired host, with what each advertises while it is connected. */
export function useNativeChatForkHosts(): NativeChatForkHostInput[] {
  const t = useTranslate()
  const environments = useAppStoreKey('runtimeEnvironments')
  // One line per connected host ("id\tcaps"): a status update re-renders only when capabilities change.
  const advertised = useAppStoreFields(
    ['runtimeEnvironments', 'runtimeStatusByEnvironmentId'],
    (state) =>
      state.runtimeEnvironments
        .flatMap((environment) => {
          const entry = state.runtimeStatusByEnvironmentId.get(environment.id)
          const status = isRuntimeHostContactRevoked(entry)
            ? null
            : lastVerifiedRuntimeStatus(entry)
          return status ? [`${environment.id}\t${(status.capabilities ?? []).join(' ')}`] : []
        })
        .join('\n')
  )
  const local = useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilitiesOrUnknown
  )
  useEffect(() => {
    void ensureLocalRuntimeCapabilities()
  }, [])
  return useMemo(() => {
    const capabilitiesById = new Map<string, string[]>()
    for (const line of advertised.split('\n').filter(Boolean)) {
      const [id = '', capabilities = ''] = line.split('\t')
      capabilitiesById.set(id, capabilities.split(' ').filter(Boolean))
    }
    const remote = environments.map((environment): NativeChatForkHostInput => ({
      id: toRuntimeExecutionHostId(environment.id),
      label: environment.name,
      capabilities: capabilitiesById.get(environment.id) ?? null
    }))
    return [
      {
        id: LOCAL_EXECUTION_HOST_ID,
        label: t('components.native-chat.fork.window.thisComputer', 'This computer'),
        capabilities: local ?? []
      },
      ...remote
    ]
  }, [advertised, environments, local, t])
}

/** The worktrees and folder workspaces whose owner is `hostId`, by name, leaving out the chat's own. */
function worktreesOnHost(
  catalog: {
    worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>
    folderWorkspaces: readonly FolderWorkspace[]
    projectGroups: readonly ProjectGroup[]
    repos: readonly Repo[]
  },
  hostId: ExecutionHostId,
  source: { hostId: ExecutionHostId; worktreeId: string }
): Worktree[] {
  const { worktreesByRepo, folderWorkspaces, repos } = catalog
  const state = useAppStore.getState()
  // The row's own host first: ids repeat across hosts, and focus must not move a row between them.
  const ownerOf = (worktree: Worktree): ExecutionHostId =>
    parseExecutionHostId(worktree.hostId)?.id ??
    getResourceExecutionHostIdForWorktree(state, worktree.id)
  // Resolved as the launch resolves them: a folder's host can come from its project group, and ids repeat.
  const folders = [...new Set(folderWorkspaces.map((workspace) => workspace.id))].flatMap((id) => {
    const result = resolveQualifiedIndexedFolderWorkspace(catalog, id, hostId)
    return result.kind === 'selected'
      ? [getFolderWorkspaceWorktree(result.value.workspace, result.value)]
      : []
  })
  const listed = [
    ...Object.values(worktreesByRepo)
      .flat()
      .filter((worktree) => repos.some((repo) => repo.id === worktree.repoId)),
    ...folders
  ]
  return listed
    .filter((worktree) => {
      const owner = ownerOf(worktree)
      return owner === hostId && !(owner === source.hostId && worktree.id === source.worktreeId)
    })
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
}

/** The workspaces that run on `hostId`, by name, leaving out the chat's own. */
export function useNativeChatForkHostWorktrees(
  hostId: ExecutionHostId,
  sourceHostId: ExecutionHostId,
  sourceWorktreeId: string
): Worktree[] {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const projectGroups = useAppStoreKey('projectGroups')
  const repos = useAppStoreKey('repos')
  return useMemo(
    () =>
      worktreesOnHost({ worktreesByRepo, folderWorkspaces, projectGroups, repos }, hostId, {
        hostId: sourceHostId,
        worktreeId: sourceWorktreeId
      }),
    [
      folderWorkspaces,
      hostId,
      projectGroups,
      repos,
      sourceHostId,
      sourceWorktreeId,
      worktreesByRepo
    ]
  )
}
