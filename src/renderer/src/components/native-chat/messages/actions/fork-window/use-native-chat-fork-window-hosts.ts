import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { getResourceExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'
import {
  folderWorkspaceRepoId,
  getFolderWorkspaceWorktree,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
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
          // A lost connection blocks picking the host; its last capabilities don't make it reachable.
          const status =
            isRuntimeHostContactRevoked(entry) || entry?.snapshot?.transport === 'disconnected'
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

const rowKey = (worktree: Pick<Worktree, 'hostId' | 'repoId' | 'id'>): string =>
  // JSON escapes a newline a discovered worktree's path can hold, so the joined list splits cleanly.
  JSON.stringify([worktree.hostId ?? '', worktree.repoId, worktree.id])

/** Keys (stamped host, repo and id) of the worktrees whose owner is `hostId`, leaving out the chat's own. */
function worktreeKeysOnHost(
  state: WorktreeRuntimeOwnerState,
  hostId: ExecutionHostId,
  source: { hostId: ExecutionHostId; worktreeId: string }
): string {
  // The row's own host first: ids repeat across hosts, and focus must not move a row between them.
  const ownerOf = (worktree: Pick<Worktree, 'id' | 'hostId'>): ExecutionHostId =>
    parseExecutionHostId(worktree.hostId)?.id ??
    getResourceExecutionHostIdForWorktree(state, worktree.id)
  return Object.values(selectWorktreesByRepo(state) ?? {})
    .flat()
    .filter((worktree) => {
      const owner = ownerOf(worktree)
      return (
        owner === hostId &&
        !(owner === source.hostId && worktree.id === source.worktreeId) &&
        (state.repos ?? []).some((repo) => repo.id === worktree.repoId)
      )
    })
    .map(rowKey)
    .concat(
      // Folder workspaces live apart from worktreesByRepo and need no git repo.
      (selectFolderWorkspaces(state) ?? []).flatMap((folder) => {
        const row = {
          id: folderWorkspaceKey(folder.id),
          hostId: getFolderWorkspaceWorktreeHostId(folder),
          repoId: folderWorkspaceRepoId(folder.projectGroupId)
        }
        return row.hostId === hostId &&
          !(row.hostId === source.hostId && row.id === source.worktreeId)
          ? [rowKey(row)]
          : []
      })
    )
    .join('\n')
}

/** The worktrees that run on `hostId`, by name, leaving out the chat's own. */
export function useNativeChatForkHostWorktrees(
  hostId: ExecutionHostId,
  sourceHostId: ExecutionHostId,
  sourceWorktreeId: string
): Worktree[] {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folderWorkspaces = useAppStoreFields(['folderWorkspaces'], selectFolderWorkspaces)
  // Hostless rows fall back to focus-dependent ownership, so track every owner input.
  const keys = useAppStoreFields(workspaceOwnerKeys, (state) =>
    worktreeKeysOnHost(state, hostId, { hostId: sourceHostId, worktreeId: sourceWorktreeId })
  )
  return useMemo(() => {
    const wanted = new Set(keys.split('\n'))
    return [
      ...Object.values(worktreesByRepo).flat(),
      ...folderWorkspaces.map((folder) => getFolderWorkspaceWorktree(folder))
    ]
      .filter((worktree) => wanted.has(rowKey(worktree)))
      .sort((left, right) => left.displayName.localeCompare(right.displayName))
  }, [keys, worktreesByRepo, folderWorkspaces])
}
