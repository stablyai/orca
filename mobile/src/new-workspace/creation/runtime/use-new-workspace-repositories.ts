import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useServerRepos } from '../../../worktree/repositories/use-server-repos'
import { useLastVisitedWorktreeRepoId } from '../../../worktree/navigation/use-last-visited-worktree-repo'
import {
  isSameMobileWorkspaceRepo,
  refreshMobileNewWorkspaceDialogSelectedRepo,
  resolveNewWorkspaceRepoSelectionGate
} from '../../../worktree/repositories/new-workspace-dialog-repo-selection'
import {
  getNewWorkspaceDialogEligibleRepos,
  resolveNewWorkspaceDialogRepoId
} from '#shared/new-workspace/new-workspace-dialog-repo'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { routeExecutionHostOf } from '../../../worktree/row-presentation/host-list-highlight'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import { resolveDraftProject } from '../../launcher/launcher-draft-project'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { useDesktopRepos } from './use-desktop-repos'

const NO_SERVER_CLIENTS: ReadonlyMap<ExecutionHostId, RpcClient> = new Map()
const RELAY_SELECTION_WAIT_MS = 1200

function parseInitialProjectExecutionHost(
  initialProject: string | null | undefined
): ExecutionHostId | null {
  if (!initialProject?.startsWith('checkout:')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(initialProject.slice('checkout:'.length))
    if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
      return canonicalExecutionHostId(parsed[0])
    }
  } catch {
    return null
  }
  return null
}

function resolvePreferredNewWorkspaceRepo(
  repos: readonly MobileWorkspaceRepo[],
  lastVisitedRepoId: string | null,
  normalizedDefaultHostId: ExecutionHostId | null
): MobileWorkspaceRepo | null {
  const preferredRepoId = resolveNewWorkspaceDialogRepoId({
    eligibleRepos: repos,
    activeRepoId: lastVisitedRepoId,
    focusedHostScope: normalizedDefaultHostId
  })
  const seedCandidates = preferredRepoId ? repos.filter((repo) => repo.id === preferredRepoId) : []
  const seedRepo =
    (normalizedDefaultHostId
      ? seedCandidates.find(
          (repo) =>
            canonicalExecutionHostId(getRepoExecutionHostId(repo)) === normalizedDefaultHostId
        )
      : undefined) ??
    seedCandidates[0] ??
    null
  if (
    !normalizedDefaultHostId ||
    !seedRepo ||
    canonicalExecutionHostId(getRepoExecutionHostId(seedRepo)) === normalizedDefaultHostId
  ) {
    return seedRepo
  }
  const seedProjectKey = getProjectIdentityKey(seedRepo)
  return (
    repos.find(
      (repo) =>
        canonicalExecutionHostId(getRepoExecutionHostId(repo)) === normalizedDefaultHostId &&
        getProjectIdentityKey(repo) === seedProjectKey
    ) ?? seedRepo
  )
}

function useRepoSelectionLock() {
  const [selectionLocked, setSelectionLocked] = useState(false)
  const selectionLockRef = useRef<'user' | 'fallback' | null>(null)
  const lockAutoSelection = useCallback(() => {
    selectionLockRef.current = 'user'
    setSelectionLocked(true)
  }, [])
  const lockWith = useCallback(
    <Args extends unknown[]>(fn: (...args: Args) => void) =>
      (...args: Args) => {
        lockAutoSelection()
        fn(...args)
      },
    [lockAutoSelection]
  )
  return { selectionLocked, selectionLockRef, lockAutoSelection, lockWith }
}

// List desktop repos immediately; add each reachable server’s repos as it responds.
export function useNewWorkspaceRepositories(args: {
  client: RpcClient | null
  serverClients?: ReadonlyMap<ExecutionHostId, RpcClient>
  hostId?: string
  visible: boolean
  preferLast?: boolean
  /** Picked once it is listed, in place of the last visited repo. */
  initialRepo?: { id: string; executionHostId: ExecutionHostId }
  /** One-shot checkout requested when opening from a project heading `+`. */
  initialProject?: string | null
  /** Called once `initialProject` is matched, superseded by a pick, or repo discovery settles. */
  onApplyInitialProject?: () => void
  /** The project shown on the computer the launcher was just moved from. */
  movedProject?: string | null
  /** The project the unsent text was written for. */
  draftProject?: string | null
  /** Desktop's configured default host for new worktrees; null/undefined keeps Automatic behavior. */
  defaultWorktreeHostId?: ExecutionHostId | null
}): {
  repos: MobileWorkspaceRepo[]
  allRepos: MobileWorkspaceRepo[]
  selectedRepo: MobileWorkspaceRepo | null
  /** True once a repo is picked, or repo discovery settled with nothing left to auto-select. */
  selectionSettled: boolean
  lastVisit: ReturnType<typeof useLastVisitedWorktreeRepoId>['visit']
  setSelectedRepo: (repo: MobileWorkspaceRepo | null) => void
  /** Keep the user's target through late default-host replies and gaps in its listing. */
  lockAutoSelection: () => void
  /** Wraps a user action so invoking it locks out late default-host auto-swaps first. */
  lockWith: <Args extends unknown[]>(fn: (...args: Args) => void) => (...args: Args) => void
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
    initialProject,
    onApplyInitialProject,
    movedProject,
    draftProject,
    defaultWorktreeHostId
  } = args
  const normalizedDefaultHostId = normalizeDefaultWorktreeHostId(defaultWorktreeHostId)
  const [relayWaitTimedOut, setRelayWaitTimedOut] = useState(false)
  const [serverGeneration, setServerGeneration] = useState(0)
  const serverRepos = useServerRepos<MobileWorkspaceRepo>(serverClients, visible, serverGeneration)
  // Added from this form; shown until its host's list has it, so the pick doesn't wait on the reread.
  const [admitted, setAdmitted] = useState<MobileWorkspaceRepo | null>(null)
  // Outlives `admitted`: a project the host already had hidden stays pickable once its row lists.
  const [admittedRepo, setAdmittedRepo] = useState<MobileWorkspaceRepo | null>(null)
  const [pickedRepo, setPickedRepo] = useState<MobileWorkspaceRepo | null>(null)
  const { selectionLocked, selectionLockRef, lockAutoSelection, lockWith } = useRepoSelectionLock()
  const setSelectedRepo = useCallback(
    (repo: MobileWorkspaceRepo | null) => {
      if (repo != null) {
        lockAutoSelection()
      }
      if (initialProject) {
        onApplyInitialProject?.()
      }
      setPickedRepo(repo)
    },
    [initialProject, lockAutoSelection, onApplyInitialProject]
  )
  const lastVisitedRepo = useLastVisitedWorktreeRepoId(hostId, visible)
  const desktop = useDesktopRepos({ client, hostId, visible })
  const desktopRepos = desktop.repos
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
  const lastVisit = args.preferLast && !selectionLocked ? lastVisitedRepo.visit : null
  const initialRepoId = initialRepo?.id
  const initialRepoHost = initialRepo?.executionHostId
  // Opened for one host's folder: every picker offers only that host, whose store holds the folder.
  const repos = useMemo(() => {
    // Hidden projects drop out as on desktop, except the one this form was opened for or just added.
    const candidates = getNewWorkspaceDialogEligibleRepos(allRepos)
    const eligible = candidates.filter(
      (repo) =>
        !isRepoHiddenFromProjects(repo) ||
        repo.id === initialRepoId ||
        (admittedRepo && isSameMobileWorkspaceRepo(repo, admittedRepo))
    )
    return initialRepoHost
      ? eligible.filter((repo) => getRepoExecutionHostId(repo) === initialRepoHost)
      : eligible
  }, [admittedRepo, allRepos, initialRepoHost, initialRepoId])
  // A failed send may restore its checkout after the last visit has locked auto-selection.
  const restoreProject = initialProject ? null : draftProject || movedProject
  const initialProjectMatch = useMemo(
    () =>
      !initialRepoId && initialProject
        ? resolveDraftProject(repos, initialProject, false)
        : undefined,
    [initialProject, initialRepoId, repos]
  )
  const restored = useMemo(
    () =>
      initialRepoId || initialProject
        ? undefined
        : resolveDraftProject(repos, restoreProject, selectionLocked && !!pickedRepo),
    [initialProject, initialRepoId, repos, restoreProject, selectionLocked, pickedRepo]
  )
  // Derive the pick so it follows updated listings and disappears when its host stops listing it.
  const selectedRepo = useMemo(
    () =>
      initialProjectMatch !== undefined
        ? initialProjectMatch
        : restored !== undefined
          ? restored
          : refreshMobileNewWorkspaceDialogSelectedRepo(repos, pickedRepo),
    [initialProjectMatch, pickedRepo, repos, restored]
  )
  const loadedServerHostIds = useMemo(() => new Set(serverRepos.keys()), [serverRepos])
  const { initialMatch, waitingForRelayServers, selectionSettled } =
    resolveNewWorkspaceRepoSelectionGate({
      visible,
      hasClient: client != null,
      repos,
      selectedRepo,
      initialRepoId,
      initialRepoHost,
      desktopFetchSettled: desktop.settled,
      serverHostIds: [...serverClients.keys()],
      loadedServerHostIds,
      relayWaitTimedOut
    })

  const initialProjectHost = parseInitialProjectExecutionHost(initialProject)
  const initialProjectIsRelayed =
    initialProjectHost !== null && parseExecutionHostId(initialProjectHost)?.kind === 'runtime'
  const initialProjectServerKey = initialProjectIsRelayed
    ? ([...serverClients.keys()].find(
        (id) => canonicalExecutionHostId(id) === canonicalExecutionHostId(initialProjectHost)
      ) ?? null)
    : null
  const initialProjectWaitingForRelay =
    visible &&
    Boolean(initialProject) &&
    !initialProjectMatch &&
    client != null &&
    initialProjectIsRelayed &&
    !relayWaitTimedOut &&
    (initialProjectServerKey === null || !loadedServerHostIds.has(initialProjectServerKey))
  const initialProjectDiscoverySettled =
    !client ||
    (initialProjectIsRelayed
      ? relayWaitTimedOut ||
        (initialProjectServerKey !== null && loadedServerHostIds.has(initialProjectServerKey))
      : desktop.settled)

  useEffect(() => {
    if (!(waitingForRelayServers || initialProjectWaitingForRelay) || relayWaitTimedOut) {
      return
    }
    const timer = setTimeout(() => setRelayWaitTimedOut(true), RELAY_SELECTION_WAIT_MS)
    return () => clearTimeout(timer)
  }, [initialProjectWaitingForRelay, relayWaitTimedOut, waitingForRelayServers])

  useEffect(() => {
    // An edited form must wait for the same host and repo or an explicit new pick.
    if (!visible || (restored === undefined && pickedRepo && selectionLockRef.current === 'user')) {
      return
    }
    if (initialRepoId) {
      if (!selectedRepo && initialMatch) {
        setPickedRepo(initialMatch)
      }
      return
    }
    if (initialProject) {
      if (initialProjectMatch) {
        setPickedRepo(initialProjectMatch)
        lockAutoSelection()
        onApplyInitialProject?.()
      } else if (initialProjectDiscoverySettled) {
        onApplyInitialProject?.()
      }
      return
    }
    if (restored !== undefined) {
      if (restored && (!pickedRepo || !isSameMobileWorkspaceRepo(pickedRepo, restored))) {
        setPickedRepo(restored)
      }
      return
    }
    if (!lastVisitedRepo.loaded || repos.length === 0) {
      return
    }
    // A relayed project can arrive after the desktop's list. Never substitute a same-id twin.
    if (lastVisit && !selectionLockRef.current) {
      const repoId = getRepoIdFromWorktreeId(lastVisit.worktreeId)
      const previous = repos.find((repo) => {
        const host = getRepoExecutionHostId(repo)
        return (
          repo.id === repoId &&
          routeExecutionHostOf(host) === lastVisit.executionHost &&
          (!normalizedDefaultHostId || canonicalExecutionHostId(host) === normalizedDefaultHostId)
        )
      })
      if (previous) {
        if (previous !== selectedRepo) {
          setPickedRepo(previous)
        }
        return
      }
    }
    const needsDefaultHostUpgrade =
      selectedRepo != null &&
      selectionLockRef.current == null &&
      normalizedDefaultHostId != null &&
      canonicalExecutionHostId(getRepoExecutionHostId(selectedRepo)) !== normalizedDefaultHostId
    if (selectedRepo && !needsDefaultHostUpgrade) {
      return
    }
    const preferredRepo = resolvePreferredNewWorkspaceRepo(
      normalizedDefaultHostId === LOCAL_EXECUTION_HOST_ID &&
        repos.some((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
        ? repos.filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
        : repos,
      lastVisitedRepo.repoId,
      normalizedDefaultHostId
    )
    if (
      preferredRepo &&
      (!selectedRepo ||
        (canonicalExecutionHostId(getRepoExecutionHostId(preferredRepo)) ===
          normalizedDefaultHostId &&
          !isSameMobileWorkspaceRepo(preferredRepo, selectedRepo)))
    ) {
      // Re-seeding after a previously selected row vanished locks out a later server reconnect swap.
      if (pickedRepo != null && selectedRepo == null) {
        selectionLockRef.current = 'fallback'
      }
      setPickedRepo(preferredRepo)
    }
  }, [
    restored,
    initialMatch,
    initialProject,
    initialProjectDiscoverySettled,
    initialProjectMatch,
    initialRepoId,
    lockAutoSelection,
    onApplyInitialProject,
    lastVisit,
    lastVisitedRepo.loaded,
    lastVisitedRepo.repoId,
    normalizedDefaultHostId,
    pickedRepo,
    repos,
    selectedRepo,
    visible
  ])

  function relist(executionHost?: ExecutionHostId): void {
    if (executionHost) {
      setServerGeneration((generation) => generation + 1)
    } else {
      desktop.reload()
    }
  }

  return {
    repos,
    allRepos,
    selectedRepo,
    selectionSettled,
    lastVisit:
      selectedRepo &&
      normalizedDefaultHostId &&
      canonicalExecutionHostId(getRepoExecutionHostId(selectedRepo)) !== normalizedDefaultHostId
        ? null
        : lastVisit,
    setSelectedRepo,
    lockAutoSelection,
    lockWith,
    loading: desktop.loading && repos.length === 0,
    // Cached rows stay usable, so a failed refresh only matters when there is nothing to pick.
    loadError: repos.length === 0 ? desktop.loadError : null,
    retryLoad: desktop.reload,
    admitRepo: (repo, executionHost) => {
      const stamped = executionHost ? { ...repo, executionHostId: executionHost } : repo
      setAdmitted(stamped)
      setAdmittedRepo(stamped)
      setSelectedRepo(stamped)
      relist(executionHost)
      return stamped
    },
    relist
  }
}
