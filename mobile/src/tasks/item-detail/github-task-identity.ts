import { useMobileTasksItemSelection } from './use-mobile-tasks-item-selection'
import { withHostedItemState, type HostedItemState } from './mobile-tasks-item-mapping'
import { useCallback, useLayoutEffect, useRef, type SetStateAction } from 'react'
import type { ActionableTaskItem, TaskItem } from '../mobile-tasks-project-workspace-types'
import type { DetailPayload, GitHubWorkItem } from '../mobile-tasks-provider-detail-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  githubWorkItemTargetKey,
  resolveGitHubWorkItemTarget,
  matchesGitHubWorkItemTarget
} from '../../../../src/shared/github/work-items/work-item-target'

export function githubTaskKey(source: GitHubWorkItem): string {
  const target = resolveGitHubWorkItemTarget(source)
  return [source.repoId, target ? githubWorkItemTargetKey(target) : source.url].join('\0')
}

export function sameGitHubTask(
  current: TaskItem | null,
  item: Extract<TaskItem, { provider: 'github' }>
): current is Extract<TaskItem, { provider: 'github' }> {
  return (
    current?.provider === 'github' && githubTaskKey(current.source) === githubTaskKey(item.source)
  )
}

/** The item a status edit or refresh hands over as a new object is still the same item. */
export function taskItemIdentity(item: ActionableTaskItem): string {
  return item.provider === 'github' ? `github:${githubTaskKey(item.source)}` : item.key
}

/** A GitLab key names no project, and saved drafts use it; another project can have the same number. */
export function taskItemResultKey(item: ActionableTaskItem): string {
  const identity = taskItemIdentity(item)
  return item.provider === 'gitlab' ? `${identity}\0${item.source.url}` : identity
}

export function requireGitHubTaskTarget(source: GitHubWorkItem) {
  const target = resolveGitHubWorkItemTarget(source)
  if (!target || !matchesGitHubWorkItemTarget(source, target)) {
    throw new Error('Unable to identify this GitHub item. Open it again from Tasks.')
  }
  return target
}

export function useMobileTasksSelection(
  hostId: string | undefined,
  client: RpcClient | null,
  readDetails: () => DetailPayload | null,
  // The shared file owner's retire/recover step, run from this listener for each real connection change.
  onConnectionChange: (connected: boolean) => void
) {
  const {
    actionItem,
    detailRequestItem,
    setActionItem: publishItem,
    hydrateActionItem: publishHydration
  } = useMobileTasksItemSelection()
  const owner = useRef({ item: actionItem, visit: {}, hostId, client, revision: 0, live: true })
  useLayoutEffect(() => {
    const current = owner.current
    current.hostId = hostId
    if (current.client !== client) {
      current.revision += 1
      current.client = client
    }
  }, [client])
  useLayoutEffect(() => {
    owner.current.live = true
    let observed: { state: ConnectionState; generation: number | undefined } | null = null
    // One owner sees every raw (state, generation) change, including a down/up pair in one render.
    const reconcile = (state: ConnectionState) => {
      const generation = client?.getGeneration?.()
      if (observed?.state === state && Object.is(observed.generation, generation)) {
        return
      }
      const first = observed === null
      observed = { state, generation }
      if (first) {
        return
      }
      if (state !== 'connected') {
        owner.current.revision += 1
      }
      onConnectionChange(state === 'connected')
    }
    const stop = client?.onStateChange(reconcile)
    if (client) {
      reconcile(client.getState())
    }
    return () => {
      stop?.()
      owner.current.live = false
      owner.current.revision += 1
    }
  }, [client, onConnectionChange])
  const setActionItem = useCallback(
    (update: SetStateAction<ActionableTaskItem | null>) => {
      const current = owner.current
      const next = typeof update === 'function' ? update(current.item) : update
      if ((next && taskItemIdentity(next)) !== (current.item && taskItemIdentity(current.item))) {
        current.visit = {}
      }
      current.item = next
      publishItem(next)
    },
    [publishItem]
  )
  const hydrateActionItem = useCallback(
    (update: SetStateAction<ActionableTaskItem | null>) => {
      const current = owner.current
      const next = typeof update === 'function' ? update(current.item) : update
      current.item = next
      publishHydration(next)
    },
    [publishHydration]
  )
  // For a state change's result. Unlike claimPublication it outlives a dropped line: the change happened, or failed, either way.
  const claimItemResult = useCallback(
    (item: ActionableTaskItem) => {
      const current = owner.current
      const { visit, hostId: selected } = current
      // Not the client: a reconnect replaces it on the same host.
      const isSameHost = () => current.live && current.hostId === selected
      return {
        isSameHost,
        /** Closes the page the change was started from; the item opened again stays, in its new state. */
        publishSuccess: (state: HostedItemState | null) => {
          if (!isSameHost() || !current.item) {
            return
          }
          if (current.visit === visit) {
            setActionItem(null)
          } else if (state && taskItemResultKey(current.item) === taskItemResultKey(item)) {
            // Not hydrate: this reads the details again, as a read still under way holds the old state.
            setActionItem(withHostedItemState(current.item, state))
          }
        }
      }
    },
    [setActionItem]
  )
  const claimPublication = useCallback(
    (item: TaskItem | null, accepted?: DetailPayload | null) => {
      const current = owner.current
      const { visit, client: selected, revision } = current
      const generation = selected?.getGeneration?.()
      return () => {
        const details = readDetails()
        return (
          current.live &&
          current.visit === visit &&
          current.client === selected &&
          current.revision === revision &&
          selected?.getState() === 'connected' &&
          selected.getGeneration?.() === generation &&
          (item?.provider !== 'github' || sameGitHubTask(current.item, item)) &&
          (accepted?.provider !== 'github' ||
            (details?.provider === 'github' &&
              details.targetKey === accepted.targetKey &&
              details.headSha === accepted.headSha &&
              details.baseSha === accepted.baseSha))
        )
      }
    },
    [readDetails]
  )
  return {
    actionItem,
    detailRequestItem,
    setActionItem,
    hydrateActionItem,
    claimPublication,
    claimItemResult
  }
}
