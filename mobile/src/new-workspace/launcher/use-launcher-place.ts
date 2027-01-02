import { useLayoutEffect, useMemo, useState } from 'react'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  HOST_LIST_POLL_MS,
  HOST_LIST_TARGET,
  hostServerWorkspacesInput,
  hostServerWorkspacesQuery
} from '../../host-screen/catalog/host-list-queries'
import { useHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { LastVisitedWorktreeOnHost } from '../../worktree/row-presentation/host-list-highlight'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'
import { useLauncherFrame } from './launcher-frame'
import { launcherPlaces } from './launcher-places'

const NO_ROWS: readonly Worktree[] = []

type PickedPlace = { projectKey: string; worktreeId: string }

/** `shown`, read back: a project key is a computer and a repo. */
function readPlace(shown: string): PickedPlace | null {
  const end = shown.indexOf('\n', shown.indexOf('\n') + 1)
  return end > 0 ? { projectKey: shown.slice(0, end), worktreeId: shown.slice(end + 1) } : null
}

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
  desktopLoading: boolean
  repo: MobileWorkspaceRepo | null
}) {
  const { enabled, desktopRows = NO_ROWS, repo, repoServer } = args
  const projectKey = repo ? `${getRepoExecutionHostId(repo)}\n${repo.id}` : ''
  const last = useLauncherFrame()?.place.last
  const [picked, setPicked] = useState(() => readPlace(last?.(args.hostId ?? '') ?? ''))
  const isServerRow = (row: Worktree) => row.hostId === repoServer
  const servers = useHostQuery(
    hostServerWorkspacesQuery,
    { hostId: args.hostId ?? '', client: args.desktopClient },
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(args.hostCapabilities ?? null),
    {
      enabled: enabled && !!args.hostId && !!repoServer,
      // A server's failed read answers with no rows, which can't say that the picked one is gone.
      refetchInterval: (data) =>
        picked && !data?.worktrees.some(isServerRow) ? HOST_LIST_POLL_MS : false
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
  const loading = repoServer ? rows.length === 0 : args.desktopLoading
  return { rows, loading, places, projectKey, picked, setPicked, enabled, repoServer }
}

export function useLauncherPlace(args: {
  catalog: ReturnType<typeof useLauncherRows>
  lastVisit: LastVisitedWorktreeOnHost | null
  hasSource: boolean
  /** Where the unsent text was to start, as `shown` gave it. */
  saved: string
  setSaved: (place: string) => void
}) {
  const { places, projectKey, picked, setPicked, enabled, repoServer } = args.catalog
  const { hasSource, lastVisit: visited, saved, setSaved } = args
  // Pin the exact visit once. Activity or removal must never redirect the task to a different row.
  useLayoutEffect(() => {
    if (hasSource && picked) {
      setPicked(null)
      setSaved('')
    } else if (
      !picked &&
      enabled &&
      !hasSource &&
      projectKey &&
      saved.startsWith(`${projectKey}\n`)
    ) {
      setPicked({ projectKey, worktreeId: saved.slice(projectKey.length + 1) })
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
  }, [
    enabled,
    hasSource,
    picked,
    places,
    projectKey,
    repoServer,
    saved,
    setPicked,
    setSaved,
    visited
  ])
  const target =
    enabled && !hasSource && picked && (!projectKey || picked.projectKey === projectKey)
      ? picked
      : null
  const place = target ? (places.find((row) => row.worktreeId === target.worktreeId) ?? null) : null
  const missing = target !== null && !place
  return {
    places,
    /** To save with the text; empty for a new workspace. */
    shown: target ? `${target.projectKey}\n${target.worktreeId}` : '',
    /** Null starts a new workspace. */
    place,
    /** The picked workspace went away: the form says so instead of quietly making a new one. */
    missing,
    /** Its computer hasn't listed them all yet, so it may still be there. */
    loading: missing && args.catalog.loading,
    choose: (worktreeId: string | null) => {
      setPicked(worktreeId === null ? null : { projectKey, worktreeId })
      setSaved(worktreeId === null ? '' : `${projectKey}\n${worktreeId}`)
    }
  }
}
