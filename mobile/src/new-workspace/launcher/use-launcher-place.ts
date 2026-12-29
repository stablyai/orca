import { useLayoutEffect, useMemo, useState } from 'react'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  HOST_LIST_TARGET,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery
} from '../../host-screen/catalog/host-list-queries'
import { useHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { LastVisitedWorktreeOnHost } from '../../worktree/row-presentation/host-list-highlight'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'
import { launcherPlaces } from './launcher-places'

const NO_ROWS: readonly Worktree[] = []

/** A workspace choice belongs to one project on one computer. */
export function useLauncherRows(args: {
  /** False where only a new workspace can be made: a folder's form, or a project group. */
  enabled: boolean
  desktopClient: RpcClient | null
  hostId: string | undefined
  hostCapabilities: readonly string[] | undefined
  /** The server the project is on; undefined for the paired computer's own. */
  repoServer: ExecutionHostId | undefined
  desktopRows: readonly Worktree[] | undefined
  repo: MobileWorkspaceRepo | null
  /** The list of places is open. */
  browsing: boolean
}) {
  const { enabled, desktopRows = NO_ROWS, repo, repoServer } = args
  const projectKey = repo ? `${getRepoExecutionHostId(repo)}\n${repo.id}` : ''
  const [readProject, setReadProject] = useState('')
  const [picked, setPicked] = useState<{ projectKey: string; worktreeId: string } | null>(null)
  const servers = useHostQuery(
    hostServerWorkspacesQuery,
    { hostId: args.hostId ?? '', client: args.desktopClient },
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(args.hostCapabilities ?? null),
    // After the first answer, only a picker or an existing selection needs live rows.
    {
      enabled:
        enabled &&
        !!args.hostId &&
        !!repoServer &&
        (args.browsing || picked?.projectKey === projectKey || readProject !== projectKey)
    }
  )
  const rows = useMemo(
    () =>
      repoServer
        ? (servers.data?.worktrees.filter((row) => row.hostId === repoServer) ?? NO_ROWS)
        : desktopRows,
    [desktopRows, repoServer, servers.data?.worktrees]
  )
  const places = useMemo(() => (enabled ? launcherPlaces(rows, repo) : []), [enabled, repo, rows])
  const answered =
    enabled &&
    repoServer &&
    servers.isSuccess &&
    !servers.isStale &&
    servers.data.answeredHostIds?.includes(repoServer)
  useLayoutEffect(() => {
    if (answered && readProject !== projectKey) {
      setReadProject(projectKey)
    }
  }, [answered, projectKey, readProject])
  return { rows, places, projectKey, picked, setPicked, enabled, repoServer }
}

export function useLauncherPlace(args: {
  catalog: ReturnType<typeof useLauncherRows>
  lastVisit: LastVisitedWorktreeOnHost | null
  hasSource: boolean
}) {
  const { places, projectKey, picked, setPicked, enabled, repoServer } = args.catalog
  const { hasSource, lastVisit: visited } = args
  // Pin the exact visit once. Activity or removal must never redirect the task to a different row.
  useLayoutEffect(() => {
    if (hasSource && picked) {
      setPicked(null)
    } else if (
      !picked &&
      enabled &&
      !hasSource &&
      visited &&
      visited.executionHost === repoServer &&
      places.some((row) => row.worktreeId === visited.worktreeId)
    ) {
      setPicked({ projectKey, worktreeId: visited.worktreeId })
    }
  }, [enabled, hasSource, picked, places, projectKey, repoServer, setPicked, visited])
  const target =
    enabled && !hasSource && picked && (!projectKey || picked.projectKey === projectKey)
      ? picked
      : null
  const place = target ? (places.find((row) => row.worktreeId === target.worktreeId) ?? null) : null
  return {
    places,
    /** Null starts a new workspace. */
    place,
    /** The picked workspace went away: the form says so instead of quietly making a new one. */
    missing: target !== null && !place,
    choose: (worktreeId: string | null) =>
      setPicked(worktreeId === null ? null : { projectKey, worktreeId })
  }
}
