import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { workspaceOfPtyId } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { composeWorktreeId, splitWorktreeId, worktreeIdentityKey } from '#shared/worktree/id'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import {
  getAllDaemonAdapters,
  inventoriesCurrentDaemon,
  type DaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-routing'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import { isFolderWorkspaceIdForRepo } from '../workspaces/catalog/folder-workspace-model'
import type { Store } from '../persistence/loading-store/store'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { listLocalRepoWorktreeGraphStrict } from '../workspaces/catalog/repo-worktrees'
import { listWslMovedProjectWorktreePaths } from '../workspaces/catalog/wsl-moved-project-worktrees'
import { isWslMoveRepoHostOwned } from '../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { listRegisteredPtys, registerPty } from './pty-registry'
import { getVerifiedLocalFolderWorkspaceKeys } from './verified-local-folder-workspaces'
import { errorMessage } from '#shared/errors/error-message'

type HydrationStore = Store

type DaemonInventory = {
  complete: boolean
  sessions: SessionInfo[]
}

type LocalRepoCatalog = {
  byId: Map<string, Repo>
  ownerCountById: Map<string, number>
}

// Match local startup budgets while allowing for Defender-heavy repositories.
export const LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS = 5_000
export const LOCAL_PTY_REGISTRY_GIT_ENUMERATION_CONCURRENCY = 4

export type LocalPtyRegistryHydrationOptions = {
  /** Backend restart: trust saved unarchived local rows before asking Git for the whole repo. */
  trustSavedLocalWorktrees?: boolean
}

let hasHydrated = false
let hydrationInFlight: Promise<void> | null = null

export function hydrateLocalPtyRegistryAtBoot(
  store: HydrationStore,
  onHydratedPty?: (ptyId: string, worktreeId: string) => void,
  options?: LocalPtyRegistryHydrationOptions
): Promise<void> {
  if (hasHydrated) {
    return Promise.resolve()
  }
  if (hydrationInFlight) {
    return hydrationInFlight
  }

  const controller = new AbortController()
  const deadline = setTimeout(() => {
    controller.abort(new Error('Boot-time pty-registry hydration deadline expired'))
  }, LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS)
  let attempt!: Promise<void>
  attempt = waitForPromiseWithSignal(
    hydrateLocalPtyRegistry(store, controller.signal, onHydratedPty, options),
    controller.signal
  )
    .then((complete) => {
      if (complete) {
        hasHydrated = true
      }
    })
    .catch((error) => {
      console.warn('[memory] Boot-time pty-registry hydration failed:', errorMessage(error))
    })
    .finally(() => {
      clearTimeout(deadline)
      if (hydrationInFlight === attempt) {
        hydrationInFlight = null
      }
    })
  hydrationInFlight = attempt
  return attempt
}

async function hydrateLocalPtyRegistry(
  store: HydrationStore,
  signal: AbortSignal,
  onHydratedPty?: (ptyId: string, worktreeId: string) => void,
  options?: LocalPtyRegistryHydrationOptions
): Promise<boolean> {
  throwIfSignalAborted(signal)
  const provider = getDaemonProvider()
  if (!provider) {
    return false
  }

  const repoCatalog = getLocalRepoCatalog(store.getRepos())
  const reposById = repoCatalog.byId
  const localWorktreeMeta = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)
  const verifiedFolderWorktreeIds = getVerifiedFolderWorktreeIds(localWorktreeMeta, repoCatalog)
  const liveGitWorktreeIdsByKey = new Map<string, string | null>()
  const resolvedRepoIds = new Set<string>()
  let inventory = await collectSessionInfos(provider, signal)
  let complete = inventory.complete
  let alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))

  for (;;) {
    const referencedRepos = new Map<string, Repo>()
    for (const info of inventory.sessions) {
      if (alreadyRegistered.has(info.sessionId)) {
        continue
      }
      const worktreeId = workspaceOfPtyId(info.sessionId)
      if (!worktreeId || isSavedLocalGitWorktree(worktreeId)) {
        continue
      }
      const parsed = splitWorktreeId(worktreeId)
      if (!parsed || resolvedRepoIds.has(parsed.repoId)) {
        continue
      }
      const repo = reposById.get(parsed.repoId)
      if (!repo || isFolderRepo(repo)) {
        resolvedRepoIds.add(parsed.repoId)
        continue
      }
      referencedRepos.set(repo.id, repo)
    }
    if (referencedRepos.size === 0) {
      break
    }
    for (const repo of referencedRepos.values()) {
      resolvedRepoIds.add(repo.id)
    }

    const worktreeResults = await mapSettledWithConcurrency(
      [...referencedRepos.values()],
      LOCAL_PTY_REGISTRY_GIT_ENUMERATION_CONCURRENCY,
      async (repo) => {
        throwIfSignalAborted(signal)
        if (isWslMoveRepoHostOwned(repo)) {
          // Saved records can name one checkout twice, such as under wsl$ and wsl.localhost.
          const paths = new Map(
            listWslMovedProjectWorktreePaths(store, repo).map((path) => [
              worktreeIdentityKey(composeWorktreeId(repo.id, path)),
              path
            ])
          )
          return { repo, paths: [...paths.values()] }
        }
        const worktrees = await waitForPromiseWithSignal(
          listLocalRepoWorktreeGraphStrict(repo, {
            ...getLocalProjectWorktreeGitOptions(store, repo),
            keepDistrosStopped: true,
            signal
          }),
          signal
        )
        throwIfSignalAborted(signal)
        return { repo, paths: worktrees.map((worktree) => worktree.path) }
      }
    )
    throwIfSignalAborted(signal)

    for (const result of worktreeResults) {
      if (result.status === 'rejected') {
        complete = false
        console.warn(
          '[memory] Worktree enumeration failed during pty-registry hydration:',
          errorMessage(result.reason)
        )
        continue
      }
      const { repo, paths } = result.value
      for (const path of paths) {
        const worktreeId = composeWorktreeId(repo.id, path)
        const key = worktreeIdentityKey(worktreeId)
        const existing = liveGitWorktreeIdsByKey.get(key)
        liveGitWorktreeIdsByKey.set(
          key,
          existing === undefined || existing === worktreeId ? worktreeId : null
        )
      }
    }

    inventory = await collectSessionInfos(provider, signal)
    complete = complete && inventory.complete
    alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  }

  throwIfSignalAborted(signal)
  const verifiedLocalFolderKeys = getVerifiedLocalFolderWorkspaceKeys({
    folderWorkspaces: store.getFolderWorkspaces(),
    projectGroups: store.getProjectGroups(),
    repos: store.getRepos()
  })
  for (const info of inventory.sessions) {
    throwIfSignalAborted(signal)
    if (alreadyRegistered.has(info.sessionId)) {
      continue
    }
    const worktreeId = workspaceOfPtyId(info.sessionId)
    if (!worktreeId || !isVerifiedLocalWorktree(worktreeId)) {
      continue
    }
    onHydratedPty?.(info.sessionId, worktreeId)
    registerPty({
      ptyId: info.sessionId,
      worktreeId,
      sessionId: info.sessionId,
      // Unmounted, so no pane owns it yet: pane-matching consumers keep seeing null.
      paneKey: null,
      // Lets the Resource Manager name the row by its tab and classify it before the pane mounts.
      ...(info.paneKey && parsePaneKey(info.paneKey) ? { restoredPaneKey: info.paneKey } : {}),
      pid:
        typeof info.pid === 'number' && Number.isFinite(info.pid) && info.pid > 0 ? info.pid : null
    })
  }
  return complete

  function isSavedLocalGitWorktree(worktreeId: string): boolean {
    if (!options?.trustSavedLocalWorktrees) {
      return false
    }
    const parsed = splitWorktreeId(worktreeId)
    const repo = parsed ? reposById.get(parsed.repoId) : undefined
    if (!parsed || !repo || isFolderRepo(repo) || !Object.hasOwn(localWorktreeMeta, worktreeId)) {
      return false
    }
    const meta = localWorktreeMeta[worktreeId]
    return Boolean(
      meta &&
      !meta.isArchived &&
      !meta.archivedCheckout &&
      hasLocalWorktreeAuthority(meta, parsed.repoId, repoCatalog)
    )
  }

  function isVerifiedLocalWorktree(worktreeId: string): boolean {
    if (isPersonWorkspaceKey(worktreeId)) {
      const home = homeOfPersonWorkspace(worktreeId)
      return home !== null && verifiedLocalFolderKeys.has(home)
    }
    if (
      verifiedLocalFolderKeys.has(worktreeId) ||
      verifiedFolderWorktreeIds.has(worktreeId) ||
      isSavedLocalGitWorktree(worktreeId)
    ) {
      return true
    }
    return typeof liveGitWorktreeIdsByKey.get(worktreeIdentityKey(worktreeId)) === 'string'
  }
}

function getLocalRepoCatalog(repos: Repo[]): LocalRepoCatalog {
  const byId = new Map<string, Repo>()
  const ownerCountById = new Map<string, number>()
  const ambiguousIds = new Set<string>()
  for (const repo of repos) {
    ownerCountById.set(repo.id, (ownerCountById.get(repo.id) ?? 0) + 1)
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    if (byId.has(repo.id)) {
      ambiguousIds.add(repo.id)
    } else {
      byId.set(repo.id, repo)
    }
  }
  for (const repoId of ambiguousIds) {
    byId.delete(repoId)
  }
  return { byId, ownerCountById }
}

function hasLocalWorktreeAuthority(
  meta: Pick<WorktreeMeta, 'hostId'>,
  repoId: string,
  repoCatalog: LocalRepoCatalog
): boolean {
  return (
    meta.hostId === LOCAL_EXECUTION_HOST_ID ||
    (meta.hostId === undefined && repoCatalog.ownerCountById.get(repoId) === 1)
  )
}

function getVerifiedFolderWorktreeIds(
  metadata: Record<string, WorktreeMeta>,
  repoCatalog: LocalRepoCatalog
): Set<string> {
  const verified = new Set<string>()
  for (const [worktreeId, meta] of Object.entries(metadata)) {
    const parsed = splitWorktreeId(worktreeId)
    const repo = parsed ? repoCatalog.byId.get(parsed.repoId) : undefined
    if (
      parsed &&
      repo &&
      isFolderRepo(repo) &&
      hasLocalWorktreeAuthority(meta, parsed.repoId, repoCatalog) &&
      isFolderWorkspaceIdForRepo(repo, worktreeId)
    ) {
      verified.add(worktreeId)
    }
  }
  return verified
}

async function collectSessionInfos(
  provider: DaemonProvider,
  signal: AbortSignal
): Promise<DaemonInventory> {
  const results = await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter) => {
      try {
        throwIfSignalAborted(signal)
        const sessions = await waitForPromiseWithSignal<SessionInfo[]>(
          adapter.listSessions(),
          signal
        )
        throwIfSignalAborted(signal)
        return { complete: true, sessions }
      } catch (error) {
        throwIfSignalAborted(signal)
        console.warn(
          '[memory] listSessions failed for one adapter during hydration:',
          errorMessage(error)
        )
        return { complete: false, sessions: [] }
      }
    })
  )
  const sessions: SessionInfo[] = []
  for (const result of results) {
    for (const session of result.sessions) {
      sessions.push(session)
    }
  }
  return {
    complete:
      inventoriesCurrentDaemon(provider) &&
      results.length > 0 &&
      results.every((result) => result.complete),
    sessions
  }
}

export function hydrateDesktopPtyRegistry(
  store: Store,
  runtime: OrcaRuntimeService,
  options?: LocalPtyRegistryHydrationOptions
): Promise<void> {
  return hydrateLocalPtyRegistryAtBoot(
    store,
    (ptyId, worktreeId) =>
      runtime.parts.window.windowOwnership.bindPty(
        ptyId,
        runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId, LOCAL_EXECUTION_HOST_ID)
      ),
    options
  )
}
