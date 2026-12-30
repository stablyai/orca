import { useEffect, useMemo, useState } from 'react'
import type { GitHubAssignableUser } from '../../../../../../src/shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../../src/shared/github/repositories/repository-identity'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { useHostQuery } from '../../../../query/host-query'
import { isHostNotConnectedError } from '../../../../query/host-query-errors'
import { noteUserOpen, takeUserOpen } from '../../../../query/user-open-intent'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  gitlabAssignableUsersQuery,
  prAssignableUsersQuery,
  prRepoParams
} from '../mobile-pr-queries'
import { gitlabReviewerSearchOpenKey } from '../mobile-gitlab-mr-queries'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'

export type ReviewerPeople = {
  // Undefined until a read for this repository lands; [] is an accepted empty list.
  users: GitHubAssignableUser[] | undefined
  error: { message: string | null } | null
  /** The user's Retry of a refused list: its one read may start a stopped WSL distro. */
  retry: () => void
}

type Target = {
  provider?: PrSidebarProvider
  hostId: string
  client: RpcClient | null
  worktreeId: string
  prRepo: GitHubOwnerRepo | null
  /** The open sheet request this list serves, or null once it closed or its PR departed. */
  request: unknown
  search: boolean
}

const NO_GITLAB_USERS_INPUT = {}

// The reviewers sheet's candidates, kept per repository: the first search of an open request reads them,
// and every later sheet for that repository starts from that list while it revalidates.
export function useReviewerPeople(target: Target): ReviewerPeople & { demanded: boolean } {
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const [searchedIn, setSearchedIn] = useState<unknown>(null)
  const isGitLab = target.provider === 'gitlab'
  const open = target.request !== null && (isGitLab || target.prRepo !== null)
  // Demand starts with the first search of an open request and stays until it ends, even if search clears.
  if (open && target.search && searchedIn !== target.request) {
    setSearchedIn(target.request)
  }
  const demanded = open && (target.search || searchedIn === target.request)
  const githubQuery = useHostQuery(
    prAssignableUsersQuery,
    { hostId: target.hostId, client: target.client },
    { exec, worktree: target.worktreeId },
    prRepoParams(target.prRepo),
    { enabled: demanded && !isGitLab }
  )
  const gitlabSearchKey = gitlabReviewerSearchOpenKey(target.worktreeId)
  const gitlabSearchedRequest = demanded && isGitLab ? target.request : null
  // Around the query's effects: a search's tap is noted for the read it starts, and ends with that commit.
  useEffect(() => {
    if (gitlabSearchedRequest !== null) {
      noteUserOpen(gitlabSearchKey)
    }
  }, [gitlabSearchKey, gitlabSearchedRequest])
  const gitlabQuery = useHostQuery(
    gitlabAssignableUsersQuery,
    { hostId: target.hostId, client: target.client },
    { exec, worktree: target.worktreeId },
    NO_GITLAB_USERS_INPUT,
    { enabled: demanded && isGitLab }
  )
  useEffect(() => {
    if (gitlabSearchedRequest !== null) {
      takeUserOpen(gitlabSearchKey)
    }
  }, [gitlabSearchKey, gitlabSearchedRequest])
  const gitlabUsers = useMemo(
    () =>
      gitlabQuery.data?.map((user): GitHubAssignableUser => ({
        login: user.username,
        name: user.name,
        avatarUrl: user.avatarUrl
      })),
    [gitlabQuery.data]
  )
  const users = open ? (isGitLab ? gitlabUsers : githubQuery.data) : undefined
  const activeQuery = isGitLab ? gitlabQuery : githubQuery
  // A dropped connection is not a refusal: the sheet says it is connecting, and the connected edge reads again.
  const refused = activeQuery.isError && !isHostNotConnectedError(activeQuery.error)
  const retry = () => {
    // Without a client the read cannot run: a note would linger and let the reconnect read start a stopped WSL distro.
    if (!target.client || !demanded) {
      return
    }
    if (isGitLab) {
      noteUserOpen(gitlabSearchKey)
    }
    void activeQuery.refetch()
    if (isGitLab) {
      // A refetch that joined a read already out never ran the queryFn; end the open so a later read stays passive.
      takeUserOpen(gitlabSearchKey)
    }
  }
  return {
    users,
    error: open && refused && !users ? { message: activeQuery.error?.message || null } : null,
    retry,
    demanded
  }
}
