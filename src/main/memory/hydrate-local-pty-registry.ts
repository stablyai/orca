import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { mapSettledWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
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
import { isFolderWorkspaceIdForRepo } from '../ipc/worktrees/folder-workspace-model'
import type { Store } from '../persistence/loading-store/store'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import type { ProjectRuntimeResolutionStore } from '../workspaces/execution-host/local-project-runtime-resolution'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { listLocalRepoWorktreeGraphStrict } from '../workspaces/catalog/repo-worktrees'
import { collectPtyHydrationInventory } from './pty-hydration-inventory'
import { listRegisteredPtys, registerPty } from './pty-registry'
import { getVerifiedLocalFolderWorkspaceKeys } from './verified-local-folder-workspaces'
import { errorMessage } from '../../shared/errors/error-message'

type HydrationStore = Pick<
  Store,
  | 'getRepos'
  | 'getProjectGroups'
  | 'getFolderWorkspaces'
  | 'getAllWorktreeMeta'
  | 'getAllWorktreeMetaForHost'
> &
  ProjectRuntimeResolutionStore

type LocalRepoCatalog = {
  byId: Map<string, Repo>
  ownerCountById: Map<string, number>
}

// Match local startup budgets while allowing for Defender-heavy repositories.
export const LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS = 5_000
export const LOCAL_PTY_REGISTRY_GIT_ENUMERATION_CONCURRENCY = 4
// Recovery does not block startup or diagnostics. It can give a large catalog more time without
// restarting expensive enumeration on every diagnostic read if the daemon is still unavailable.
const LOCAL_PTY_REGISTRY_RECOVERY_DEADLINE_MS = 60_000
const LOCAL_PTY_REGISTRY_RECOVERY_COOLDOWN_MS = 30_000

let hasHydrated = false
let hydrationInFlight: Promise<void> | null = null
type HydratedPtyListener = (ptyId: string, worktreeId: string) => void
let bootContext: { store: HydrationStore; onHydratedPty?: HydratedPtyListener } | null = null
let recoverAfter = 0

export function hydrateLocalPtyRegistryAtBoot(
  store: HydrationStore,
  onHydratedPty?: HydratedPtyListener
): Promise<void> {
  bootContext = { store, onHydratedPty }
  return startLocalPtyRegistryHydration(bootContext, 'boot')
}

/** Local diagnostics reports partial coverage even before the startup hook provides a store. */
export function recoverIncompleteLocalPtyRegistry(): boolean {
  if (hasHydrated) {
    return false
  }
  if (bootContext && !hydrationInFlight && performance.now() >= recoverAfter) {
    void startLocalPtyRegistryHydration(bootContext, 'recovery')
  }
  return true
}

function startLocalPtyRegistryHydration(
  { store, onHydratedPty }: NonNullable<typeof bootContext>,
  phase: 'boot' | 'recovery'
): Promise<void> {
  if (hasHydrated) {
    return Promise.resolve()
  }
  if (hydrationInFlight) {
    return hydrationInFlight
  }

  const recovery = phase === 'recovery'
  const timeoutMs = recovery
    ? LOCAL_PTY_REGISTRY_RECOVERY_DEADLINE_MS
    : LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS
  const controller = new AbortController()
  const deadline = setTimeout(() => {
    controller.abort(new Error('PTY registry hydration deadline expired'))
  }, timeoutMs)
  if (recovery) {
    deadline.unref()
  }
  let attempt!: Promise<void>
  attempt = waitForPromiseWithSignal(
    hydrateLocalPtyRegistry(store, controller.signal, recovery, onHydratedPty),
    controller.signal
  )
    .then((complete) => {
      if (complete) {
        hasHydrated = true
      }
    })
    .catch((error) => {
      console.warn('[memory] PTY registry hydration failed:', errorMessage(error))
    })
    .finally(() => {
      clearTimeout(deadline)
      if (recovery) {
        recoverAfter = performance.now() + LOCAL_PTY_REGISTRY_RECOVERY_COOLDOWN_MS
      }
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
  connectedOnly: boolean,
  onHydratedPty?: HydratedPtyListener
): Promise<boolean> {
  throwIfSignalAborted(signal)
  const provider = getDaemonProvider()
  if (!provider) {
    return false
  }

  const repoCatalog = getLocalRepoCatalog(store.getRepos())
  const reposById = repoCatalog.byId
  const liveGitWorktreeIdsByKey = new Map<string, string | null>()
  const resolvedRepoIds = new Set<string>()
  let inventory = await collectPtyHydrationInventory(provider, signal, connectedOnly)
  try {
    let complete = inventory.complete
    let alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))

    for (;;) {
      const referencedRepos = new Map<string, Repo>()
      for (const { info } of inventory.sessions) {
        if (alreadyRegistered.has(info.sessionId)) {
          continue
        }
        const parsed = splitWorktreeId(parsePtySessionId(info.sessionId).worktreeId ?? '')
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

      inventory.dispose()
      inventory = await collectPtyHydrationInventory(provider, signal, connectedOnly)
      complete = complete && inventory.complete
      alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
    }

    throwIfSignalAborted(signal)
    // The active provider may have changed while we waited for worktree verification.
    if (connectedOnly && provider !== getDaemonProvider()) {
      return false
    }
    const currentRepos = store.getRepos()
    const currentRepoCatalog = getLocalRepoCatalog(currentRepos)
    const verifiedFolderWorktreeIds = getVerifiedFolderWorktreeIds(store, currentRepoCatalog)
    const verifiedLocalFolderKeys = getVerifiedLocalFolderWorkspaceKeys({
      folderWorkspaces: store.getFolderWorkspaces(),
      projectGroups: store.getProjectGroups(),
      repos: currentRepos
    })
    alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
    for (const { info, isCurrent } of inventory.sessions) {
      throwIfSignalAborted(signal)
      if (alreadyRegistered.has(info.sessionId)) {
        continue
      }
      if (!isCurrent()) {
        complete = false
        continue
      }
      const { worktreeId } = parsePtySessionId(info.sessionId)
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
          typeof info.pid === 'number' && Number.isFinite(info.pid) && info.pid > 0
            ? info.pid
            : null
      })
    }
    return complete

    function isVerifiedLocalWorktree(worktreeId: string): boolean {
      if (isPersonWorkspaceKey(worktreeId)) {
        const home = homeOfPersonWorkspace(worktreeId)
        return home !== null && verifiedLocalFolderKeys.has(home)
      }
      if (verifiedLocalFolderKeys.has(worktreeId) || verifiedFolderWorktreeIds.has(worktreeId)) {
        return true
      }
      const repoId = splitWorktreeId(worktreeId)?.repoId
      const repo = repoId ? currentRepoCatalog.byId.get(repoId) : undefined
      return (
        repo !== undefined &&
        !isFolderRepo(repo) &&
        typeof liveGitWorktreeIdsByKey.get(worktreeIdentityKey(worktreeId)) === 'string'
      )
    }
  } finally {
    inventory.dispose()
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
