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
import { collectSessionInfos } from './local-pty-boot-inventory'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import { isFolderWorkspaceIdForRepo } from '../ipc/worktrees/folder-workspace-model'
import type { Store } from '../persistence/loading-store/store'
import { readAllWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { listLocalRepoWorktreeGraphStrict } from '../workspaces/catalog/repo-worktrees'
import {
  listRegisteredPtys,
  registerPty,
  unregisterPty,
  type PtyRegistration
} from './pty-registry'
import { getVerifiedLocalFolderWorkspaceKeys } from './verified-local-folder-workspaces'
import { errorMessage } from '../../shared/errors/error-message'

type LocalRepoCatalog = {
  byId: Map<string, Repo>
  ownerCountById: Map<string, number>
}

// Match local startup budgets while allowing for Defender-heavy repositories.
export const LOCAL_PTY_REGISTRY_BOOT_HYDRATION_DEADLINE_MS = 5_000
export const LOCAL_PTY_REGISTRY_GIT_ENUMERATION_CONCURRENCY = 4

// Only boot rows are provisional. A live registration replaces the object, even for a reused ID.
const bootRows = new WeakSet<PtyRegistration>()
let hasHydrated = false
let hydrationInFlight: Promise<void> | null = null

export function hydrateLocalPtyRegistryAtBoot(
  store: Store,
  onHydratedPty?: (ptyId: string, worktreeId: string) => void,
  onLiveSessions?: () => void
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
    hydrateLocalPtyRegistry(store, controller.signal, onHydratedPty, onLiveSessions),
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
  store: Store,
  signal: AbortSignal,
  onHydratedPty?: (ptyId: string, worktreeId: string) => void,
  onLiveSessions?: () => void
): Promise<boolean> {
  throwIfSignalAborted(signal)
  const provider = getDaemonProvider()
  if (!provider) {
    return false
  }

  const repoCatalog = getLocalRepoCatalog(store.getRepos())
  const reposById = repoCatalog.byId
  const verifiedFolderWorktreeIds = getVerifiedFolderWorktreeIds(store, repoCatalog)
  const liveGitWorktreeIdsByKey = new Map<string, string | null>()
  const resolvedRepoIds = new Set<string>()
  const relist = async (onLive?: () => void) => {
    for (const prior of listRegisteredPtys()) {
      if (bootRows.has(prior) && (prior.pid !== null || prior.restoredPaneKey)) {
        const pending = { ...prior, pid: null, restoredPaneKey: undefined }
        bootRows.add(pending)
        registerPty(pending)
      }
    }
    const listing = await collectSessionInfos(provider, signal, registerVerified, onLive)
    throwIfSignalAborted(signal)
    if (listing.complete && provider === getDaemonProvider()) {
      const ids = new Set(listing.sessions.map((info) => info.sessionId))
      for (const prior of listRegisteredPtys()) {
        if (bootRows.has(prior) && !ids.has(prior.ptyId)) {
          unregisterPty(prior.ptyId)
        }
      }
      registerVerified(listing.sessions)
    }
    return listing
  }
  let inventory = await relist(onLiveSessions)
  let complete = inventory.complete

  for (;;) {
    const alreadyRegistered = new Set(
      listRegisteredPtys()
        .filter((pty) => !bootRows.has(pty))
        .map((pty) => pty.ptyId)
    )
    const referencedRepos = new Map<string, Repo>()
    for (const info of inventory.sessions) {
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

    inventory = await relist()
    complete = complete && inventory.complete
  }

  return complete && provider === getDaemonProvider()

  function registerVerified(sessions: SessionInfo[]): void {
    throwIfSignalAborted(signal)
    if (provider !== getDaemonProvider()) {
      return
    }
    const registered = new Map(listRegisteredPtys().map((pty) => [pty.ptyId, pty]))
    const verifiedLocalFolderKeys = getVerifiedLocalFolderWorkspaceKeys({
      folderWorkspaces: store.getFolderWorkspaces(),
      projectGroups: store.getProjectGroups(),
      repos: store.getRepos()
    })
    for (const info of sessions) {
      throwIfSignalAborted(signal)
      const prior = registered.get(info.sessionId)
      if (prior && !bootRows.has(prior)) {
        continue
      }
      const { worktreeId } = parsePtySessionId(info.sessionId)
      if (!worktreeId || !isVerifiedLocalWorktree(worktreeId)) {
        continue
      }
      const row: PtyRegistration = {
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
      }
      registered.set(info.sessionId, row)
      bootRows.add(row)
      registerPty(row)
      if (!prior) {
        onHydratedPty?.(info.sessionId, worktreeId)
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

function getVerifiedFolderWorktreeIds(store: Store, repoCatalog: LocalRepoCatalog): Set<string> {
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
