import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../shared/execution-host/host-setting-overrides'
import {
  EMPTY_RETIRED_NAME_REGISTRY,
  isEmptyRetiredNameRegistry,
  mergeRetiredNameRegistries,
  type RetiredNameRegistry
} from '../../../../shared/worktree/naming/retired-name-registry'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  computeRemoteWorktreePath,
  computeWorktreePathAsync,
  getWorktreePathSettings,
  hasConfiguredWorktreeLocation
} from '../../../ipc/worktrees/paths/worktree-logic'
import { worktreePathComparisonKey } from '../../catalog/worktree-path-comparison-key'
import {
  retirementHostIdentity,
  retirementNamespaceKey,
  retirementNamespaceKeysToRead,
  type SshTargetLookup
} from './worktree-retirement-namespace'
import { discoverRetiredWorktreeNames } from './worktree-retirement-discovery'
import { runRetirementBackfillScan } from './worktree-retirement-backfill-scan'
import { hasCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { getWslHomeAsync } from '../../../wsl/discovery/distro-catalog'
import { wslHomeUnlessStopped } from '../../../wsl/discovery/wsl-home-unless-stopped'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { getWorktreeMirrorDistro } from '../../execution-host/project-runtime-git-options'
import type { ProjectRuntimeResolutionStore } from '../../execution-host/local-project-runtime-resolution'

const RETIREMENT_PROBE_NAME = 'orca-retirement-probe'

type WslHomeRead = (distro: string) => Promise<string | null>

type RetirementRuntimeStore = {
  getProjects?: ProjectRuntimeResolutionStore['getProjects']
  getSettings?: ProjectRuntimeResolutionStore['getSettings']
}
type RetirementReadStore = RetirementRuntimeStore & {
  getRetiredWorktreeNameRegistry(repoId: string): RetiredNameRegistry
  getRetiredWorktreeNameRegistryForNamespace?(namespaceKey: string): RetiredNameRegistry
  getSshTarget?: SshTargetLookup
}
type RetirementBackfillStore = RetirementRuntimeStore & {
  mergeRetiredWorktreeNames(repoId: string, names: Iterable<string>): boolean
}
type RetirementWriteStore = RetirementRuntimeStore & {
  addRetiredWorktreeName(repoId: string, name: string): void
  mergeRetiredWorktreeNamesForNamespace?(namespaceKey: string, names: Iterable<string>): boolean
  getSshTarget?: SshTargetLookup
}
export function hasRetiredNameRegistryStore<
  T extends RetirementRuntimeStore & Partial<RetirementReadStore & RetirementBackfillStore>
>(store: T): store is T & RetirementReadStore & RetirementBackfillStore {
  return (
    typeof store.getRetiredWorktreeNameRegistry === 'function' &&
    typeof store.mergeRetiredWorktreeNames === 'function'
  )
}
type RetirementPathSettings = Pick<
  GlobalSettings,
  'nestWorkspaces' | 'workspaceDir' | 'hostSettingOverrides'
> & {
  wslMirrorDistro?: string
}

function withMirrorDistro(
  store: RetirementRuntimeStore,
  repo: Repo,
  settings: RetirementPathSettings
): RetirementPathSettings {
  const distro = getWorktreeMirrorDistro(store, repo)
  return distro ? { ...settings, wslMirrorDistro: distro } : settings
}

export { normalizeRetirableGeneratedName } from './retirable-generated-name'

/** Failed sparse rollback can leave the rejected create's path occupied. */
export function failedWorktreeCreationNeedsRetirement(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'cleanupFailed' in error &&
    error.cleanupFailed === true
  )
}

async function getRetirementProbePath(
  repo: Repo,
  settings: RetirementPathSettings,
  readHome: WslHomeRead
): Promise<string> {
  // The mirror distro places workspaces in its home, so the key must match the backfill scan and the create path.
  const pathSettings = getWorktreePathSettings(repo, settings, settings.wslMirrorDistro)
  return repo.connectionId
    ? computeRemoteWorktreePath(RETIREMENT_PROBE_NAME, repo.path, pathSettings, {
        useConfiguredAbsolutePath: hasConfiguredWorktreeLocation(repo, settings)
      })
    : computeWorktreePathAsync(RETIREMENT_PROBE_NAME, repo.path, pathSettings, readHome)
}

export function getRemoteRetirementNamespaceKey(
  repo: Repo,
  settings: RetirementPathSettings,
  lookupSshTarget?: SshTargetLookup
): string | null {
  if (!repo.connectionId) {
    return null
  }
  const pathSettings = getWorktreePathSettings(repo, settings)
  const probePath = computeRemoteWorktreePath(RETIREMENT_PROBE_NAME, repo.path, pathSettings, {
    useConfiguredAbsolutePath: hasConfiguredWorktreeLocation(repo, settings)
  })
  return retirementNamespaceKey(retirementHostIdentity(repo, lookupSshTarget), probePath)
}

/** Read the pre-host-directory sibling namespace during upgrade; new writes use only the canonical path. */
export function getRemoteRetirementNamespaceKeysToRead(
  repo: Repo,
  namespaceKey: string,
  settings: RetirementPathSettings,
  lookupSshTarget?: SshTargetLookup
): string[] {
  const keys = retirementNamespaceKeysToRead(repo, namespaceKey, lookupSshTarget)
  if (
    !getRepoRoutingConnectionId(repo) ||
    repo.worktreeBasePath?.trim() ||
    getHostSettingOverride(settings, getRepoExecutionHostId(repo), 'defaultWorktreeLocation') ===
      undefined
  ) {
    return keys
  }

  // Before host Workspace Directory support, remote probes used the client default and fell back
  // to a sibling of the repo. Retain those tombstones while reading the new host-scoped namespace.
  const previousProbePath = computeRemoteWorktreePath(RETIREMENT_PROBE_NAME, repo.path, settings, {
    useConfiguredAbsolutePath: false
  })
  const previousNamespaceKey = retirementNamespaceKey(
    retirementHostIdentity(repo, lookupSshTarget),
    previousProbePath
  )
  for (const key of retirementNamespaceKeysToRead(repo, previousNamespaceKey, lookupSshTarget)) {
    if (!keys.includes(key)) {
      keys.push(key)
    }
  }
  return keys
}

const COLLISION_KEY_CACHE_MAX = 512
const collisionKeyCache = new Map<string, string>()

/** Repos share retirements when their workspace names would occupy the same path. */
async function getRetirementCollisionKey(
  repo: Repo,
  settings: RetirementPathSettings,
  lookupSshTarget?: SshTargetLookup,
  readHome: WslHomeRead = getWslHomeAsync
): Promise<string> {
  const hostIdentity = retirementHostIdentity(repo, lookupSshTarget)
  const workspaceRoot = getWorktreePathSettings(repo, settings).workspaceDir
  const cacheKey = [
    hostIdentity,
    repo.path,
    repo.worktreeBasePath ?? '',
    hasConfiguredWorktreeLocation(repo, settings) ? 'configured' : 'sibling-fallback',
    workspaceRoot,
    settings.nestWorkspaces ? 'nested' : 'flat',
    settings.wslMirrorDistro ?? ''
  ].join('\u0000')
  const cached = collisionKeyCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const key = retirementNamespaceKey(
    hostIdentity,
    await getRetirementProbePath(repo, settings, readHome)
  )
  // Do not cache a stopped distro's fallback namespace; a later successful home probe can change it.
  const homeDistro = parseWslPath(repo.path)?.distro ?? settings.wslMirrorDistro
  if (homeDistro && !hasCachedWslHome(homeDistro)) {
    return key
  }
  if (collisionKeyCache.size >= COLLISION_KEY_CACHE_MAX) {
    collisionKeyCache.clear()
  }
  collisionKeyCache.set(cacheKey, key)
  return key
}

/** Provisioning replaces both runtime address and filesystem. */
function isRuntimeOwnedRetirementHost(repo: Repo): boolean {
  const parsed = parseExecutionHostId(getRepoExecutionHostId(repo))
  return parsed?.kind === 'ssh' && isRuntimeOwnedSshTargetId(parsed.targetId)
}

function sshTargetLookup(store: { getSshTarget?: SshTargetLookup }): SshTargetLookup {
  return (targetId) => store.getSshTarget?.(targetId)
}

/** Repo-id storage survives path settings changes; namespace storage survives project removal. */
function readNamespaceRegistry(
  store: RetirementReadStore,
  repo: Repo,
  namespaceKeys: readonly string[],
  settings: RetirementPathSettings,
  lookup: SshTargetLookup
): RetiredNameRegistry {
  let registry = EMPTY_RETIRED_NAME_REGISTRY
  const keys = new Set(
    namespaceKeys.flatMap((namespaceKey) =>
      getRemoteRetirementNamespaceKeysToRead(repo, namespaceKey, settings, lookup)
    )
  )
  for (const key of keys) {
    const stored = store.getRetiredWorktreeNameRegistryForNamespace?.(key)
    registry = stored ? mergeRetiredNameRegistries(registry, stored) : registry
  }
  return registry
}

/** Resolve peer namespaces lazily, only for repos with retirements to share. */
export async function getRetiredNameRegistryForRepo(
  store: RetirementReadStore & RetirementBackfillStore,
  repo: Repo,
  repos: readonly Repo[],
  settings: RetirementPathSettings,
  /** A listing (the new-workspace dialog) is no user act: it never probes a stopped distro's home (E9). */
  options: { passive?: boolean } = {}
): Promise<RetiredNameRegistry> {
  if (isFolderRepo(repo)) {
    return EMPTY_RETIRED_NAME_REGISTRY
  }
  const lookup = sshTargetLookup(store)
  const pathSettings = withMirrorDistro(store, repo, settings)
  const readHome = options.passive ? wslHomeUnlessStopped : getWslHomeAsync
  let collisionKey: string | null = null
  try {
    collisionKey = await ensureRetiredWorktreeNamesBackfilled(store, repo, pathSettings, {
      passive: options.passive
    })
  } catch (error) {
    console.warn(`[worktrees] retirement backfill failed for repo ${repo.id}:`, error)
  }
  let registry = store.getRetiredWorktreeNameRegistry(repo.id)
  if (store.getRetiredWorktreeNameRegistryForNamespace) {
    collisionKey ??= await getRetirementCollisionKey(repo, pathSettings, lookup, readHome)
    const namespaceKeys = [collisionKey]
    if (pathSettings.wslMirrorDistro) {
      // Mirror repos' names were once stored under the unmirrored Windows key; read it, write only the new one.
      const { wslMirrorDistro: _mirror, ...unmirrored } = pathSettings
      namespaceKeys.push(await getRetirementCollisionKey(repo, unmirrored, lookup, readHome))
    }
    registry = mergeRetiredNameRegistries(
      registry,
      readNamespaceRegistry(store, repo, namespaceKeys, settings, lookup)
    )
  }
  for (const candidate of repos) {
    if (candidate.id === repo.id || isFolderRepo(candidate)) {
      continue
    }
    const candidateRegistry = store.getRetiredWorktreeNameRegistry(candidate.id)
    if (isEmptyRetiredNameRegistry(candidateRegistry)) {
      continue
    }
    collisionKey ??= await getRetirementCollisionKey(repo, pathSettings, lookup, readHome)
    if (
      (await getRetirementCollisionKey(
        candidate,
        withMirrorDistro(store, candidate, settings),
        lookup,
        // A peer's distro is no part of this act: never start it to compare keys (E9).
        wslHomeUnlessStopped
      )) !== collisionKey
    ) {
      continue
    }
    registry = mergeRetiredNameRegistries(registry, candidateRegistry)
  }
  return registry
}

export async function retireGeneratedWorktreeName(
  store: RetirementWriteStore,
  repo: Repo,
  settings: RetirementPathSettings,
  name: string
): Promise<void> {
  store.addRetiredWorktreeName(repo.id, name)
  // Mirror outside the repo row so remove/re-add retains names that directory backfill cannot recover.
  // Ephemeral runtime endpoints would spend capped namespace slots on filesystems that are discarded anyway.
  if (
    isFolderRepo(repo) ||
    !store.mergeRetiredWorktreeNamesForNamespace ||
    isRuntimeOwnedRetirementHost(repo)
  ) {
    return
  }
  try {
    const namespaceKey = await getRetirementCollisionKey(
      repo,
      withMirrorDistro(store, repo, settings),
      sshTargetLookup(store)
    )
    store.mergeRetiredWorktreeNamesForNamespace(namespaceKey, [name])
  } catch (error) {
    console.warn(`[worktrees] failed to persist retirement namespace for ${repo.id}:`, error)
  }
}

function parentPath(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '')
  const separatorIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return separatorIndex < 0 ? '' : trimmed.slice(0, separatorIndex)
}

/** Resolve WSL homes asynchronously to avoid blocking the composer and warm later sync callers' cache. */
export async function ensureRetiredWorktreeNamesBackfilled(
  store: RetirementBackfillStore,
  repo: Repo,
  settings: RetirementPathSettings,
  options: { passive?: boolean } = {}
): Promise<string | null> {
  // Agent state belongs to the execution host; a missing connectionId does not make a runtime repo local.
  if (isFolderRepo(repo) || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  let homeHeld = false
  const probePath = await computeWorktreePathAsync(
    RETIREMENT_PROBE_NAME,
    repo.path,
    getWorktreePathSettings(repo, settings, settings.wslMirrorDistro),
    options.passive
      ? async (distro) => {
          const home = await wslHomeUnlessStopped(distro)
          homeHeld = home === null
          return home
        }
      : getWslHomeAsync
  )
  // Without the home the probe path is a fallback root; a later open scans the real one.
  if (homeHeld) {
    return null
  }
  const scanKey = `${getRepoExecutionHostId(repo)}:${worktreePathComparisonKey(probePath)}`
  const names = await runRetirementBackfillScan(store, scanKey, () =>
    discoverRetiredWorktreeNames({ workspaceRoots: [parentPath(probePath)] })
  )
  // Each repo must receive the names even when another repo already populated the namespace scan cache.
  store.mergeRetiredWorktreeNames(repo.id, names)
  return scanKey
}
