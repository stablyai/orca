import type { BrowserWindow } from 'electron'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { setFolderRepoGitUpgradeWakeListener } from './folder-repo-git-upgrade-wake'
import type * as FolderRepoGitUpgradeModule from './folder-repo-git-upgrade'
import { hasLiveFullWindowOrFallback } from '../../../host/full-window-broadcast-port'

const INITIAL_PROBE_DELAY_MS = 2_000
const IDLE_BACKSTOP_MS = 30_000

let loadedModule: typeof FolderRepoGitUpgradeModule | null = null
let pendingLoad: Promise<typeof FolderRepoGitUpgradeModule> | null = null
let activeContext: { store: Store; mainWindow: BrowserWindow } | null = null
let probeTimer: ReturnType<typeof setTimeout> | null = null

// Local stat cannot observe SSH roots; WSL UNC roots follow their existing runtime watch policy.
export function isFolderRepoGitUpgradeCandidate(repo: Repo): boolean {
  return (
    isFolderRepo(repo) &&
    !getRepoRoutingConnectionId(repo) &&
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !isWslBackedPath(repo.path)
  )
}

function clearProbeTimer(): void {
  if (probeTimer) {
    clearTimeout(probeTimer)
    probeTimer = null
  }
}

function scheduleProbe(delayMs: number): void {
  clearProbeTimer()
  probeTimer = setTimeout(() => {
    probeTimer = null
    probeForCandidates()
  }, delayMs)
  probeTimer.unref?.()
}

function probeForCandidates(): void {
  clearProbeTimer()
  if (loadedModule || pendingLoad || !activeContext) {
    return
  }
  if (!hasLiveFullWindowOrFallback(activeContext.mainWindow)) {
    return
  }
  if (!activeContext.store.getRepos().some(isFolderRepoGitUpgradeCandidate)) {
    scheduleProbe(IDLE_BACKSTOP_MS)
    return
  }
  pendingLoad = import('./folder-repo-git-upgrade')
  void pendingLoad
    .then((mod) => {
      loadedModule = mod
      pendingLoad = null
      if (!activeContext || !hasLiveFullWindowOrFallback(activeContext.mainWindow)) {
        return
      }
      mod.startFolderRepoGitUpgradeWatch(activeContext.store, activeContext.mainWindow)
    })
    .catch((error) => {
      pendingLoad = null
      console.warn('[folder-repo-git-upgrade] failed to load watch:', error)
      if (activeContext && hasLiveFullWindowOrFallback(activeContext.mainWindow)) {
        scheduleProbe(IDLE_BACKSTOP_MS)
      }
    })
}

export function startLazyFolderRepoGitUpgradeWatch(store: Store, mainWindow: BrowserWindow): void {
  if (!hasLiveFullWindowOrFallback(mainWindow)) {
    return
  }
  activeContext = { store, mainWindow }
  if (loadedModule) {
    loadedModule.startFolderRepoGitUpgradeWatch(store, mainWindow)
    return
  }
  setFolderRepoGitUpgradeWakeListener(() => {
    probeForCandidates()
  })
  if (!pendingLoad) {
    // Avoid store reads on attach; defer the initial candidate check to match the eager poller.
    scheduleProbe(INITIAL_PROBE_DELAY_MS)
  }
}

export function stopLazyFolderRepoGitUpgradeWatch(): void {
  activeContext = null
  clearProbeTimer()
  if (loadedModule) {
    loadedModule.stopFolderRepoGitUpgradeWatch()
    return
  }
  setFolderRepoGitUpgradeWakeListener(null)
}
