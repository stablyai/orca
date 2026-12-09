import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../../src/shared/execution-host/default-worktree-host'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { cachedHostRepos } from '../../../host-screen/catalog/host-list-queries'
import { listHostRepos } from '../../../worktree/repositories/server-repos'
import { useServerReposWithSettled } from '../../../worktree/repositories/use-server-repos'
import { useLastVisitedWorktreeRepoId } from '../../../worktree/navigation/use-last-visited-worktree-repo'
import {
  isSameMobileWorkspaceRepo,
  refreshMobileNewWorkspaceDialogSelectedRepo
} from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import {
  getNewWorkspaceDialogEligibleRepos,
  resolveNewWorkspaceDialogRepoId
} from '../../../../../src/shared/new-workspace/new-workspace-dialog-repo'
import { pickerRepos } from '../../../../../src/shared/project/catalog/hidden-projects'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'

const NO_SERVER_CLIENTS: ReadonlyMap<ExecutionHostId, RpcClient> = new Map()
const DEFAULT_HOST_WAIT_MS = 1200

// List desktop repos immediately; add each reachable server’s repos as it responds.
export function useNewWorkspaceRepositories(args: {
  client: RpcClient | null
  serverClients?: ReadonlyMap<ExecutionHostId, RpcClient>
  hostId?: string
  visible: boolean
  /** Picked once it is listed, in place of the last visited repo. */
  initialRepo?: { id: string; executionHostId: ExecutionHostId }
  /** Desktop's configured default host for new worktrees; null/undefined keeps Automatic behavior. */
  defaultWorktreeHostId?: ExecutionHostId | null
  /** False while waiting for desktop settings so the single initial pick uses the saved default. */
  defaultWorktreeHostReady?: boolean
  /** False while relay server discovery is still loading its first snapshot. */
  relayHostsLoaded?: boolean
}): {
  repos: MobileWorkspaceRepo[]
  allRepos: MobileWorkspaceRepo[]
  selectedRepo: MobileWorkspaceRepo | null
  setSelectedRepo: (repo: MobileWorkspaceRepo | null) => void
  loading: boolean
  /** Set when the project list failed to load and nothing is cached to show. */
  loadError: string | null
  retryLoad: () => void
  /** A project just added on its host: listed and picked now, and its host's list read again. */
  admitRepo: (repo: MobileWorkspaceRepo, executionHost?: ExecutionHostId) => MobileWorkspaceRepo
  /** Reads a host's list again, for a project added there that isn't to be picked. */
  relist: (executionHost?: ExecutionHostId) => void
} {
  const {
    client,
    serverClients = NO_SERVER_CLIENTS,
    hostId,
    visible,
    initialRepo,
    defaultWorktreeHostId,
    defaultWorktreeHostReady = true,
    relayHostsLoaded = true
  } = args
  const normalizedDefaultHostId = normalizeDefaultWorktreeHostId(defaultWorktreeHostId)
  const queryClient = useQueryClient()
  // The host list's repos, so the form opens with them while repo.list answers.
  const [initialRepos] = useState(() => cachedHostRepos<MobileWorkspaceRepo>(queryClient, hostId))
  const [desktopRepos, setDesktopRepos] = useState<MobileWorkspaceRepo[]>(initialRepos ?? [])
  const [desktopReposSettled, setDesktopReposSettled] = useState(initialRepos != null)
  const [serverGeneration, setServerGeneration] = useState(0)
  const { reposByHost: serverRepos, settledHosts: settledServerHosts } =
    useServerReposWithSettled<MobileWorkspaceRepo>(serverClients, visible, serverGeneration)
  const parsedDefaultHost = normalizedDefaultHostId
    ? parseExecutionHostId(normalizedDefaultHostId)
    : null
  const defaultServerKey =
    parsedDefaultHost?.kind === 'runtime'
      ? ([...serverClients.keys()].find(
          (id) => canonicalExecutionHostId(id) === normalizedDefaultHostId
        ) ?? null)
      : null
  const defaultHostTargetReady = !parsedDefaultHost
    ? true
    : parsedDefaultHost.kind === 'runtime'
      ? !client ||
        (relayHostsLoaded && (!defaultServerKey || settledServerHosts.has(defaultServerKey)))
      : !client || desktopReposSettled
  const [defaultHostWaitTimedOut, setDefaultHostWaitTimedOut] = useState(false)
  // Added from this form; shown until its host's list has it, so the pick doesn't wait on the reread.
  const [admitted, setAdmitted] = useState<MobileWorkspaceRepo | null>(null)
  // Outlives `admitted`: a project the host already had hidden stays pickable once its row lists.
  const [admittedId, setAdmittedId] = useState<string | null>(null)
  const [pickedRepo, setSelectedRepo] = useState<MobileWorkspaceRepo | null>(null)
  const [loading, setLoading] = useState(initialRepos == null)
  // Null until a read fails; an empty string is a refusal with no reason to show.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const lastVisitedRepo = useLastVisitedWorktreeRepoId(hostId, visible)
  // Why: trust checks count same-id rows on every host, as desktop does; only the picker filters.
  // Listed now by its own host: that row stands for it from here on, even if it later goes.
  if (
    admitted &&
    [...desktopRepos, ...[...serverRepos.values()].flat()].some((repo) =>
      isSameMobileWorkspaceRepo(repo, admitted)
    )
  ) {
    setAdmitted(null)
  }
  const allRepos = useMemo(() => {
    const listed =
      serverRepos.size === 0 ? desktopRepos : [...desktopRepos, ...[...serverRepos.values()].flat()]
    // A server that stopped answering takes its added project with it, as its listing goes.
    const admittedHost = admitted?.executionHostId
    const admittedReachable =
      !admittedHost || parseExecutionHostId(admittedHost)?.kind !== 'runtime'
        ? true
        : serverClients.has(admittedHost)
    return admitted &&
      admittedReachable &&
      !listed.some((repo) => isSameMobileWorkspaceRepo(repo, admitted))
      ? [...listed, admitted]
      : listed
  }, [admitted, desktopRepos, serverClients, serverRepos])
  const initialRepoId = initialRepo?.id
  const initialRepoHost = initialRepo?.executionHostId
  // Opened for one host's folder: every picker offers only that host, whose store holds the folder.
  const repos = useMemo(() => {
    // Hidden projects drop out as on desktop, except the one this form was opened for or just added.
    const candidates = getNewWorkspaceDialogEligibleRepos(allRepos)
    const eligible = candidates.filter(
      (repo) => repo.id === admittedId || pickerRepos([repo], initialRepoId).length > 0
    )
    return initialRepoHost
      ? eligible.filter((repo) => getRepoExecutionHostId(repo) === initialRepoHost)
      : eligible
  }, [admittedId, allRepos, initialRepoHost, initialRepoId])
  // Derive the pick so it follows updated listings and disappears when its host stops listing it.
  const selectedRepo = useMemo(
    () => refreshMobileNewWorkspaceDialogSelectedRepo(repos, pickedRepo),
    [pickedRepo, repos]
  )

  useEffect(() => {
    if (!visible || selectedRepo || !initialRepoId) {
      return
    }
    // Waits for its host's listing: a same-id repo on another host is a different repo.
    const initial = repos.find(
      (repo) => repo.id === initialRepoId && getRepoExecutionHostId(repo) === initialRepoHost
    )
    if (initial) {
      setSelectedRepo(initial)
    }
  }, [initialRepoHost, initialRepoId, repos, selectedRepo, visible])

  const waitingForDefaultHost =
    visible &&
    !initialRepoId &&
    lastVisitedRepo.loaded &&
    !selectedRepo &&
    repos.length > 0 &&
    (!defaultWorktreeHostReady || !defaultHostTargetReady)

  useEffect(() => {
    if (!waitingForDefaultHost || defaultHostWaitTimedOut) {
      return
    }
    const timer = setTimeout(() => setDefaultHostWaitTimedOut(true), DEFAULT_HOST_WAIT_MS)
    return () => clearTimeout(timer)
  }, [defaultHostWaitTimedOut, waitingForDefaultHost])

  useEffect(() => {
    if (
      !visible ||
      initialRepoId ||
      !lastVisitedRepo.loaded ||
      ((!defaultWorktreeHostReady || !defaultHostTargetReady) && !defaultHostWaitTimedOut) ||
      selectedRepo ||
      repos.length === 0
    ) {
      return
    }
    const preferredRepoId = resolveNewWorkspaceDialogRepoId({
      eligibleRepos: repos,
      activeRepoId: lastVisitedRepo.repoId,
      focusedHostScope: normalizedDefaultHostId
    })
    const seedCandidates = preferredRepoId
      ? repos.filter((repo) => repo.id === preferredRepoId)
      : []
    const seedRepo =
      (normalizedDefaultHostId
        ? seedCandidates.find(
            (repo) =>
              canonicalExecutionHostId(getRepoExecutionHostId(repo)) === normalizedDefaultHostId
          )
        : undefined) ??
      seedCandidates[0] ??
      null
    let preferredRepo = seedRepo
    if (normalizedDefaultHostId && seedRepo) {
      const seedProjectKey = getProjectIdentityKey(seedRepo)
      const matchingOnDefault = repos.find(
        (repo) =>
          canonicalExecutionHostId(getRepoExecutionHostId(repo)) === normalizedDefaultHostId &&
          getProjectIdentityKey(repo) === seedProjectKey
      )
      if (matchingOnDefault) {
        preferredRepo = matchingOnDefault
      }
    }
    if (preferredRepo) {
      setSelectedRepo(preferredRepo)
    }
  }, [
    defaultHostTargetReady,
    defaultHostWaitTimedOut,
    defaultWorktreeHostReady,
    initialRepoId,
    lastVisitedRepo.loaded,
    lastVisitedRepo.repoId,
    normalizedDefaultHostId,
    repos,
    selectedRepo,
    visible
  ])

  useEffect(() => {
    if (!visible || !client) {
      return
    }
    let stale = false
    setLoading(true)
    setLoadError(null)
    void listHostRepos<MobileWorkspaceRepo>(client)
      .then((listed) => {
        if (stale) {
          return
        }
        if (!listed) {
          setLoadError('')
          return
        }
        setDesktopRepos(listed)
      })
      .catch((err: unknown) => {
        if (!stale) {
          setLoadError(err instanceof Error ? err.message : '')
        }
      })
      .finally(() => {
        if (!stale) {
          setDesktopReposSettled(true)
          setLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [visible, client, hostId, loadAttempt])

  function relist(executionHost?: ExecutionHostId): void {
    if (executionHost) {
      setServerGeneration((generation) => generation + 1)
    } else {
      setLoadAttempt((attempt) => attempt + 1)
    }
  }

  return {
    repos,
    allRepos,
    selectedRepo,
    setSelectedRepo,
    loading: loading && repos.length === 0,
    // Cached rows stay usable, so a failed refresh only matters when there is nothing to pick.
    loadError: repos.length === 0 ? loadError : null,
    retryLoad: () => setLoadAttempt((attempt) => attempt + 1),
    admitRepo: (repo, executionHost) => {
      const stamped = executionHost ? { ...repo, executionHostId: executionHost } : repo
      setAdmitted(stamped)
      setAdmittedId(stamped.id)
      setSelectedRepo(stamped)
      relist(executionHost)
      return stamped
    },
    relist
  }
}
