import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { Repo } from '#shared/repository/repo-types'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { worktreeIdsEqual } from '#shared/worktree/id'
import type { Worktree } from '#shared/worktree/types'
import { resolveDeleteTargetGitContext } from './use-delete-worktree-status-hydration'

type ListedAutomations = RpcResultByMethod['automation.list']

const NOTHING_LISTED: ReadonlyMap<string, ListedAutomations> = new Map()

/** Automations whose runs need this workspace; one-off waits stay unlisted, as on the Automations page. */
function countAutomationsInWorkspace(
  { automations, items = [] }: ListedAutomations,
  worktreeId: string,
  connectionId: string | null | undefined
): number {
  // A worktree id can repeat across the hosts one list covers.
  const onHost = new Set(
    items
      .filter(({ selector }) =>
        connectionId
          ? selector.kind === 'ssh' && selector.targetId === connectionId
          : selector.kind === 'self'
      )
      .map(({ automationId }) => automationId)
  )
  return automations.filter(
    ({ id, enabled, once, workspaceMode, workspaceId }) =>
      enabled &&
      !once &&
      workspaceMode === 'existing' &&
      workspaceId &&
      worktreeIdsEqual(workspaceId, worktreeId) &&
      onHost.has(id)
  ).length
}

/** Never gates deletion: until a host lists its automations, or if it can't, they count as none. */
export function useWorkspaceAutomationCount(
  targets: readonly Worktree[],
  repos: readonly Repo[]
): number {
  const [listedByHost, setListedByHost] = useState(NOTHING_LISTED)
  const workspaces = targets.flatMap((target) => {
    const context = resolveDeleteTargetGitContext(target, repos)
    return context
      ? [
          {
            id: target.id,
            connectionId: context.connectionId,
            host: JSON.stringify(context.target)
          }
        ]
      : []
  })
  const hostsKey = JSON.stringify([...new Set(workspaces.map(({ host }) => host))].sort())
  useEffect(() => {
    const controller = new AbortController()
    const hosts: string[] = JSON.parse(hostsKey)
    for (const host of hosts) {
      void callRuntimeRpc(JSON.parse(host), 'automation.list', undefined, {
        timeoutMs: 15_000,
        signal: controller.signal
      }).then(
        (listed) =>
          !controller.signal.aborted &&
          setListedByHost((lists) => new Map(lists).set(host, listed)),
        () => undefined
      )
    }
    return () => {
      controller.abort()
      setListedByHost(NOTHING_LISTED)
    }
  }, [hostsKey])

  return workspaces.reduce((count, { id, connectionId, host }) => {
    const listed = listedByHost.get(host)
    return listed ? count + countAutomationsInWorkspace(listed, id, connectionId) : count
  }, 0)
}
