import {
  createRegisteredMainWorktreeProbe,
  type RegisteredMainWorktreeProbe
} from '../workspaces/catalog/registered-main-worktree-path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import {
  mapSettledWithConcurrency,
  mapWithConcurrency
} from '../../shared/concurrency/map-with-concurrency'
import { parsePtySessionId } from '../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import { splitWorktreeId, worktreeIdentityKey } from '../../shared/worktree/id'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../shared/workspace/identity/person-workspace-key'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import {
  getAllDaemonAdapters,
  type DaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-routing'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import { isFolderWorkspaceIdForRepo } from '../ipc/worktrees/folder-workspace-model'
import type { Store } from '../persistence/loading-store/store'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { listLocalRepoWorktreeGraphStrict } from '../workspaces/catalog/repo-worktrees'
import { isPtyRegistered, registerPty } from './pty-registry'
import { getVerifiedLocalFolderWorkspaceKeys } from './verified-local-folder-workspaces'
import { errorMessage } from '../../shared/errors/error-message'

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

let hasHydrated = false
let hydrationInFlight: Promise<void> | null = null

export function hydrateLocalPtyRegistryAtBoot(
  store: HydrationStore,
  onHydratedPty?: (ptyId: string, worktreeId: string) => void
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
    hydrateLocalPtyRegistry(store, controller.signal, onHydratedPty),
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
  onHydratedPty?: (ptyId: string, worktreeId: string) => void
): Promise<boolean> {
  throwIfSignalAborted(signal)
  const provider = getDaemonProvider()
  if (!provider) {
    return false
  }

  const repoCatalog = getLocalRepoCatalog(store.getRepos())
  const verifiedFolderWorktreeIds = getVerifiedFolderWorktreeIds(store, repoCatalog)
  const liveGitWorktreeIdsByKey = new Map<string, string | null>()
  const pendingMainChecks: RegisteredMainWorktreeProbe[] = []
  const resolvedRepoIds = new Set<string>()
  let inventory = await collectSessionInfos(provider, signal)
  let complete = inventory.complete

  for (;;) {
    const referencedRepos = new Map<string, Repo>()
    for (const info of inventory.sessions) {
      if (isPtyRegistered(info.sessionId)) {
        continue
      }
      const parsed = splitWorktreeId(parsePtySessionId(info.sessionId).worktreeId ?? '')
      if (!parsed || resolvedRepoIds.has(parsed.repoId)) {
        continue
      }
      const repo = repoCatalog.byId.get(parsed.repoId)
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
        const worktrees = await waitForPromiseWithSignal(
          listLocalRepoWorktreeGraphStrict(repo, {
            ...getLocalProjectWorktreeGitOptions(store, repo),
            signal
          }),
          signal
        )
        throwIfSignalAborted(signal)
        return { repo, worktrees }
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
      const { repo, worktrees } = result.value
      const verify = createRegisteredMainWorktreeProbe(store, repo, worktrees)
      if (verify) {
        pendingMainChecks.push(verify)
      }
      for (const worktree of worktrees) {
        const worktreeId = `${repo.id}::${worktree.path}`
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
  }

  throwIfSignalAborted(signal)
  const verifiedLocalFolderKeys = getVerifiedLocalFolderWorkspaceKeys({
    folderWorkspaces: store.getFolderWorkspaces(),
    projectGroups: store.getProjectGroups(),
    repos: store.getRepos()
  })
  registerVerifiedSessions(isVerifiedLocalWorktree)
  if (pendingMainChecks.length) {
    const verified = await mapWithConcurrency(
      pendingMainChecks,
      LOCAL_PTY_REGISTRY_GIT_ENUMERATION_CONCURRENCY,
      (verify) => verify(signal)
    )
    const aliases = new Set(verified.filter((id) => id !== null))
    if (aliases.size) {
      inventory = await collectSessionInfos(provider, signal)
      complete = complete && inventory.complete
      registerVerifiedSessions((id) => aliases.has(id))
    }
  }
  return complete

  function registerVerifiedSessions(verified: (worktreeId: string) => boolean): void {
    for (const info of inventory.sessions) {
      throwIfSignalAborted(signal)
      if (isPtyRegistered(info.sessionId)) {
        continue
      }
      const { worktreeId } = parsePtySessionId(info.sessionId)
      if (!worktreeId || !verified(worktreeId)) {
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
          typeof info.pid === 'number' && Number.isFinite(info.pid) && info.pid > 0
            ? info.pid
            : null
      })
    }
  }

  function isVerifiedLocalWorktree(worktreeId: string): boolean {
    if (isPersonWorkspaceKey(worktreeId)) {
      const home = homeOfPersonWorkspace(worktreeId)
      return home !== null && verifiedLocalFolderKeys.has(home)
    }
    if (verifiedLocalFolderKeys.has(worktreeId) || verifiedFolderWorktreeIds.has(worktreeId)) {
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

function getVerifiedFolderWorktreeIds(
  store: HydrationStore,
  repoCatalog: LocalRepoCatalog
): Set<string> {
  const verified = new Set<string>()
  const metadata = readAllWorktreeMetaForHost(store, LOCAL_EXECUTION_HOST_ID)
  for (const [worktreeId, meta] of Object.entries(metadata)) {
    const parsed = splitWorktreeId(worktreeId)
    const repo = parsed ? repoCatalog.byId.get(parsed.repoId) : undefined
    const hasLocalAuthority =
      meta.hostId === LOCAL_EXECUTION_HOST_ID ||
      (meta.hostId === undefined && repoCatalog.ownerCountById.get(parsed?.repoId ?? '') === 1)
    if (
      repo &&
      isFolderRepo(repo) &&
      hasLocalAuthority &&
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
  return {
    complete: results.length > 0 && results.every((result) => result.complete),
    sessions: results.flatMap((result) => result.sessions)
  }
}
