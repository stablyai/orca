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

/** The worktrees whose owner is `hostId`, by name, leaving out the chat's own. */
function worktreesOnHost(
  worktreesByRepo: Readonly<Record<string, readonly Worktree[]>>,
  repos: readonly { id: string }[],
  hostId: ExecutionHostId,
  source: { hostId: ExecutionHostId; worktreeId: string }
): Worktree[] {
  const state = useAppStore.getState()
  // The row's own host first: ids repeat across hosts, and focus must not move a row between them.
  const ownerOf = (worktree: Worktree): ExecutionHostId =>
    parseExecutionHostId(worktree.hostId)?.id ??
    getResourceExecutionHostIdForWorktree(state, worktree.id)
  return Object.values(worktreesByRepo)
    .flat()
    .filter((worktree) => {
      const owner = ownerOf(worktree)
      return (
        owner === hostId &&
        !(owner === source.hostId && worktree.id === source.worktreeId) &&
        repos.some((repo) => repo.id === worktree.repoId)
      )
    })
    .sort((left, right) => left.displayName.localeCompare(right.displayName))
}

/** The worktrees that run on `hostId`, by name, leaving out the chat's own. */
export function useNativeChatForkHostWorktrees(
  hostId: ExecutionHostId,
  sourceHostId: ExecutionHostId,
  sourceWorktreeId: string
): Worktree[] {
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const repos = useAppStoreKey('repos')
  return useMemo(
    () =>
      worktreesOnHost(worktreesByRepo, repos, hostId, {
        hostId: sourceHostId,
        worktreeId: sourceWorktreeId
      }),
    [hostId, repos, sourceHostId, sourceWorktreeId, worktreesByRepo]
  )
}
