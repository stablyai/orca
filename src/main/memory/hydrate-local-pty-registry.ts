import {
  getLocalRepoCatalog,
  publishPtyInventoryRows,
  type HydrationStore
} from './pty-hydration-commit'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { mapSettledWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import { parsePtySessionId } from '../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import { splitWorktreeId, worktreeIdentityKey } from '../../shared/worktree/id'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { listLocalRepoWorktreeGraphStrict } from '../workspaces/catalog/repo-worktrees'
import {
  collectPtyHydrationInventory,
  sameCurrentPtyHydrationInventory
} from './pty-hydration-inventory'
import { listRegisteredPtys } from './pty-registry'
import { errorMessage } from '../../shared/errors/error-message'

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
      const rowsByRepo = new Map<string, typeof inventory.sessions>()
      for (const row of inventory.sessions) {
        const { info } = row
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
        if (connectedOnly) {
          const rows = rowsByRepo.get(repo.id) ?? []
          rows.push(row)
          rowsByRepo.set(repo.id, rows)
        }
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
          rememberGraph(repo, worktrees)
          if (connectedOnly) {
            // Hold the daemon watch and publish in the same turn as the Git membership proof.
            publishRows(rowsByRepo.get(repo.id) ?? [], repo)
          }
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
      }

      if (connectedOnly) {
        break
      }
      inventory.dispose()
      inventory = await collectPtyHydrationInventory(provider, signal, connectedOnly)
      complete = complete && inventory.complete
      alreadyRegistered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
    }

    if (connectedOnly) {
      const currentReposById = getLocalRepoCatalog(store.getRepos()).byId
      const registeredNow = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
      publishRows(
        inventory.sessions.filter(({ info }) => {
          const repoId = splitWorktreeId(parsePtySessionId(info.sessionId).worktreeId ?? '')?.repoId
          const repo = repoId ? reposById.get(repoId) : undefined
          const currentRepo = repoId ? currentReposById.get(repoId) : undefined
          if (
            repo &&
            isFolderRepo(repo) &&
            currentRepo &&
            !isFolderRepo(currentRepo) &&
            !registeredNow.has(info.sessionId)
          ) {
            // A folder converted during enumeration needs fresh Git membership proof on retry.
            complete = false
            return false
          }
          return !repo || isFolderRepo(repo)
        })
      )
    } else {
      publishRows(inventory.sessions)
    }
    if (connectedOnly && complete) {
      // The first observation and Git proofs authorized only the rows already published.
      // A fresh inventory is a completeness check, never a second publication pass.
      const refreshed = await collectPtyHydrationInventory(provider, signal, true)
      try {
        throwIfSignalAborted(signal)
        return (
          provider === getDaemonProvider() &&
          sameCurrentPtyHydrationInventory(provider, inventory, refreshed)
        )
      } finally {
        refreshed.dispose()
      }
    }
    return complete

    function rememberGraph(
      repo: Repo,
      worktrees: Awaited<ReturnType<typeof listLocalRepoWorktreeGraphStrict>>
    ): void {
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

    function publishRows(rows: typeof inventory.sessions, proofRepo?: Repo): void {
      throwIfSignalAborted(signal)
      if (connectedOnly && provider !== getDaemonProvider()) {
        complete = false
        return
      }
      complete =
        publishPtyInventoryRows(
          store,
          signal,
          rows,
          liveGitWorktreeIdsByKey,
          onHydratedPty,
          proofRepo
        ) && complete
    }
  } finally {
    inventory.dispose()
  }
}
