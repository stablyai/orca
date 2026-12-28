import { useMemo, useState } from 'react'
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
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileWorkspaceRepo } from '../creation/forms/new-worktree-modal-types'
import { launcherPlaces } from './launcher-places'

const NO_ROWS: readonly Worktree[] = []

/** Where the launcher starts: a new workspace unless the user picks one that is there, for that project only. */
export function useLauncherPlace(args: {
  /** False where only a new workspace can be made: a folder's form, or a project group. */
  enabled: boolean
  desktopClient: RpcClient | null
  hostId: string | undefined
  hostCapabilities: readonly string[] | undefined
  /** The server the project is on; undefined for the paired computer's own. */
  repoServer: ExecutionHostId | undefined
  desktopRows: readonly Worktree[] | undefined
  repo: MobileWorkspaceRepo | null
  /** A picked issue, PR or branch always starts a new workspace. */
  hasSource: boolean
  /** The list of places is open. */
  browsing: boolean
}) {
  const { enabled, desktopRows = NO_ROWS, repo, repoServer } = args
  const projectKey = repo ? `${getRepoExecutionHostId(repo)}\n${repo.id}` : ''
  const [found, setFound] = useState('')
  const [picked, setPicked] = useState<{ projectKey: string; worktreeId: string } | null>(null)
  const servers = useHostQuery(
    hostServerWorkspacesQuery,
    { hostId: args.hostId ?? '', client: args.desktopClient },
    HOST_LIST_TARGET,
    hostServerWorkspacesInput(args.hostCapabilities ?? null),
    // Its rows change with every agent turn there, so once found they are read only while picked from.
    {
      enabled:
        enabled &&
        !!args.hostId &&
        !!repoServer &&
        (args.browsing || picked?.projectKey === projectKey || found !== projectKey)
    }
  )
  const rows = repoServer ? (servers.data?.worktrees ?? NO_ROWS) : desktopRows
  const places = useMemo(() => (enabled ? launcherPlaces(rows, repo) : []), [enabled, repo, rows])
  if (repoServer && servers.isFetchedAfterMount && places.length > 0 && found !== projectKey) {
    setFound(projectKey)
  }
  if (args.hasSource && picked) {
    // Dropped rather than hidden, so clearing the source later doesn't bring it back.
    setPicked(null)
  }
  const pickedId = picked?.projectKey === projectKey && !args.hasSource ? picked.worktreeId : null
  return {
    places,
    /** Null starts a new workspace. */
    place: pickedId ? (places.find((row) => row.worktreeId === pickedId) ?? null) : null,
    /** The picked workspace went away: the form says so instead of quietly making a new one. */
    missing: pickedId !== null && !places.some((row) => row.worktreeId === pickedId),
    choose: (worktreeId: string | null) =>
      setPicked(worktreeId === null ? null : { projectKey, worktreeId })
  }
}
