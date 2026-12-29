import type { BrowserWindow } from 'electron'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'
import { recordedCopyWorktreeIds } from '../../../perforce/perforce-copy-worktrees'
import { findExtraFolderWorkspaceIds } from '../../../workspaces/catalog/folder-workspace-meta-presence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { inspectFolderToGitConversion } from '../../../workspaces/catalog/folder-repo-git-conversion'
import { prepareLocalWorktreeRootUnlessStopped } from '../../../workspaces/creation/worktree-root-preparation'
import { invalidateAuthorizedRootsCache } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { findReposWithChangedRemoteConfig } from '../../../workspaces/catalog/missing-remote-config'
import { scheduleMissingRepoGitRemoteIdentityEnrichment } from '../../../workspaces/catalog/lazy-repo-git-enrichment'
import { notifyReposChanged } from '../../../runtime/events/repos-changed-notification'
import { notifyWorktreesChanged } from '../../../workspaces/catalog/worktree-change-notifications'
import { setFolderRepoGitUpgradeWakeListener } from '../../../workspaces/catalog/folder-repo-git-upgrade-wake'
import {
  isFolderRepoGitUpgradeCandidate,
  isParkedOnClosedWindow
} from './lazy-folder-repo-git-upgrade'
import {
  createWorktreePollerWindowVisibility,
  WORKTREE_BASE_POLL_INTERVAL_MS,
  type WorktreePollerWindowVisibility
} from '../../../workspaces/watchers/base-directory/worktree-base-directory-poller'
import { WORKTREE_BASE_BACKSTOP_TICKS } from '../../../workspaces/watchers/base-directory/worktree-base-directory-marker-poller'
import { hasLiveFullWindowOrFallback } from '../../../host/full-window-broadcast-port'
import { readWorktreeStats } from '../../../workspaces/watchers/stat-worker/worktree-stat-client'

// Empty catalogs idle until mutations wake fast polling.
const IDLE_POLL_INTERVAL_MS = WORKTREE_BASE_POLL_INTERVAL_MS * WORKTREE_BASE_BACKSTOP_TICKS

type UpgradeWatch = {
  store: Store
  /** Null on a headless serve host, which has no window to notify or park on. */
  mainWindow: BrowserWindow | null
  /** Started by a headless serve host: a closed desktop window must not stop polling. */
  headless: boolean
  hasCandidates: boolean
  visibility: WorktreePollerWindowVisibility
  unsubscribeVisibility: () => void
  pollIntervalMs: number
  idlePollIntervalMs: number
  timer: ReturnType<typeof setTimeout> | null
  parkedWhileHidden: boolean
  disposed: boolean
  stop: AbortController
  nextRemoteConfigCheckAt: number
  onRemoteChanged: () => void
}

let activeWatch: UpgradeWatch | null = null

// Re-probe rejected Git markers only after their identity changes.
const rejectedMarkers = new Map<string, string>()

// Trusting a repo edits Git config, not .git, so ownership refusals retry on a doubling backoff.
const UNTRUSTED_RETRY_MIN_MS = 2 * 60_000
const UNTRUSTED_RETRY_MAX_MS = 30 * 60_000
const untrustedMarkers = new Map<
  string,
  { signature: string; retryAtMs: number; retryDelayMs: number }
>()

const isUpgradeCandidate = isFolderRepoGitUpgradeCandidate

// The repo write would refuse upgrades hiding extra folder workspaces; skip without logging an error.
function hasExtraFolderWorkspaces(store: Store, repo: Repo): boolean {
  // Why host-scoped: another host sharing this repo id and path keeps its copies in its own rows.
  return (
    findExtraFolderWorkspaceIds(repo, store.getAllWorktreeMeta()).length > 0 ||
    recordedCopyWorktreeIds(store, repo).size > 0
  )
}

/** Hide external worktrees only when stored and Git root spellings match, or symlinked projects could lose their only workspace. */
async function resolveUpgrade(
  repoPath: string
): Promise<
  { folderUpgradeGitRootPath?: string; externalWorktreeVisibility?: 'hide' } | 'untrusted' | null
> {
  const { conversion, ownershipError } = await inspectFolderToGitConversion(repoPath)
  if (!conversion) {
    return ownershipError ? 'untrusted' : null
  }
  return conversion.rootSpellingMatches
    ? { ...conversion.updates, externalWorktreeVisibility: 'hide' }
    : conversion.updates
}

type UpgradeResult = 'upgraded' | 'blocked' | 'untrusted' | 'rejected'

async function upgradeFolderRepo(watch: UpgradeWatch, repo: Repo): Promise<UpgradeResult> {
  const repoId = repo.id
  // Re-read after the marker stat: the repo can be removed or already upgraded mid-tick.
  const current = watch.store.getRepo(repoId)
  if (!current || current.path !== repo.path || !isUpgradeCandidate(current)) {
    return 'blocked'
  }
  if (hasExtraFolderWorkspaces(watch.store, current)) {
    return 'blocked'
  }
  const inspectedPath = current.path
  const updates = await resolveUpgrade(inspectedPath)
  const latest = watch.store.getRepo(repoId)
  if (
    watch.disposed ||
    !latest ||
    !isUpgradeCandidate(latest) ||
    latest.path !== inspectedPath ||
    hasExtraFolderWorkspaces(watch.store, latest)
  ) {
    return 'blocked'
  }
  if (updates === 'untrusted') {
    return 'untrusted'
  }
  if (!updates) {
    return 'rejected'
  }
  const upgraded = watch.store.updateRepo(latest, { kind: 'git', ...updates })
  if (!upgraded) {
    return 'upgraded'
  }
  await prepareLocalWorktreeRootUnlessStopped(watch.store, upgraded)
  invalidateAuthorizedRootsCache()
  if (watch.disposed) {
    return 'upgraded'
  }
  // Reuse mutation notifications for paired clients and newly eligible base/common-dir watchers (#11994).
  notifyReposChanged(watch.mainWindow)
  notifyWorktreesChanged(watch.mainWindow, repoId)
  return 'upgraded'
}

async function pollOnce(watch: UpgradeWatch): Promise<void> {
  // Closed macOS windows leave the app running; keep polling while headless or any full window stays open.
  const candidates = isParkedOnClosedWindow(watch)
    ? []
    : watch.store.getRepos().filter(isUpgradeCandidate)
  watch.hasCandidates = candidates.length > 0
  const liveKeys = new Set(candidates.map((repo) => normalizeRuntimePathForComparison(repo.path)))
  const markers = candidates.length
    ? await readWorktreeStats(
        { type: 'folder-markers', paths: candidates.map((repo) => repo.path) },
        watch.stop.signal
      )
    : null
  if (markers && markers.type !== 'folder-markers') {
    throw new Error('Unexpected folder marker stat reply')
  }
  for (const [index, signature] of markers?.signatures ?? []) {
    if (watch.disposed) {
      return
    }
    const repo = candidates[index]!
    const key = normalizeRuntimePathForComparison(repo.path)
    if (rejectedMarkers.get(key) === signature) {
      continue
    }
    const untrusted = untrustedMarkers.get(key)
    const backingOff = untrusted?.signature === signature
    if (backingOff && performance.now() < untrusted.retryAtMs) {
      continue
    }
    const result = await upgradeFolderRepo(watch, repo)
    if (watch.disposed) {
      return
    }
    if (result === 'rejected') {
      rejectedMarkers.set(key, signature)
    }
    if (result === 'untrusted') {
      const retryDelayMs = backingOff
        ? Math.min(untrusted.retryDelayMs * 2, UNTRUSTED_RETRY_MAX_MS)
        : UNTRUSTED_RETRY_MIN_MS
      untrustedMarkers.set(key, {
        signature,
        retryAtMs: performance.now() + retryDelayMs,
        retryDelayMs
      })
    } else {
      untrustedMarkers.delete(key)
    }
  }
  if (watch.disposed) {
    return
  }
  for (const markers of [rejectedMarkers, untrustedMarkers]) {
    for (const key of markers.keys()) {
      if (!liveKeys.has(key)) {
        markers.delete(key)
      }
    }
  }
}

/** Without a desktop window no Git watcher reports a remote added to a project that had none. */
async function recheckAddedRemotes(watch: UpgradeWatch): Promise<void> {
  const now = performance.now()
  if (watch.disposed || hasLiveFullWindowOrFallback(null) || now < watch.nextRemoteConfigCheckAt) {
    return
  }
  watch.nextRemoteConfigCheckAt = now + IDLE_POLL_INTERVAL_MS
  const changed = await findReposWithChangedRemoteConfig(watch.store.getRepos(), watch.stop.signal)
  if (watch.disposed) {
    return
  }
  for (const { id } of changed) {
    scheduleMissingRepoGitRemoteIdentityEnrichment(watch.store, {
      recheckRepoId: id,
      onChanged: watch.onRemoteChanged
    })
  }
}

function scheduleTick(watch: UpgradeWatch): void {
  const delay = watch.hasCandidates ? watch.pollIntervalMs : watch.idlePollIntervalMs
  watch.timer = setTimeout(() => void runTick(watch), delay)
  watch.timer.unref?.()
}

function wakeWatch(watch: UpgradeWatch): void {
  if (watch.disposed) {
    return
  }
  watch.hasCandidates = true
  if (watch.timer) {
    clearTimeout(watch.timer)
    watch.timer = null
  } else if (!(watch.headless && watch.parkedWhileHidden)) {
    // Only resume a missing timer when headless mode takes over a watch parked on a hidden window.
    return
  }
  watch.parkedWhileHidden = false
  scheduleTick(watch)
}

async function runTick(watch: UpgradeWatch): Promise<void> {
  watch.timer = null
  if (watch.disposed) {
    return
  }
  // A headless host keeps polling: its window may close while hidden, and nothing would wake it.
  if (!watch.headless && !watch.visibility.isWindowVisible()) {
    watch.parkedWhileHidden = true
    return
  }
  try {
    await pollOnce(watch)
    await recheckAddedRemotes(watch)
  } catch {
    // Transient fs error: retry on the next tick.
  }
  if (!watch.disposed) {
    scheduleTick(watch)
  }
}

/** Poll one .git stat per local folder project, park when hidden, and replace window ownership on reattachment. */
export function startFolderRepoGitUpgradeWatch(
  store: Store,
  mainWindow: BrowserWindow | null,
  options: { pollIntervalMs?: number; idlePollIntervalMs?: number; headless?: boolean } = {}
): void {
  if (mainWindow !== null && !hasLiveFullWindowOrFallback(mainWindow)) {
    return
  }
  const headless = mainWindow === null || options.headless === true
  if (activeWatch) {
    activeWatch.store = store
    activeWatch.headless ||= headless
    // A headless start must not drop the window a desktop activation attached.
    activeWatch.mainWindow = mainWindow ?? activeWatch.mainWindow
    wakeWatch(activeWatch)
    return
  }
  const watch: UpgradeWatch = {
    store,
    mainWindow,
    headless,
    // Avoid store reads on attach; the first tick resolves the appropriate cadence.
    hasCandidates: true,
    visibility: createWorktreePollerWindowVisibility(() => watch.mainWindow),
    unsubscribeVisibility: () => {},
    pollIntervalMs: options.pollIntervalMs ?? WORKTREE_BASE_POLL_INTERVAL_MS,
    idlePollIntervalMs: options.idlePollIntervalMs ?? IDLE_POLL_INTERVAL_MS,
    timer: null,
    parkedWhileHidden: false,
    disposed: false,
    stop: new AbortController(),
    nextRemoteConfigCheckAt: 0,
    onRemoteChanged: () => notifyReposChanged(watch.mainWindow)
  }
  activeWatch = watch
  setFolderRepoGitUpgradeWakeListener(() => wakeWatch(watch))
  watch.unsubscribeVisibility = watch.visibility.onWindowBecameVisible(() => {
    if (watch.disposed || !watch.parkedWhileHidden) {
      return
    }
    watch.parkedWhileHidden = false
    void runTick(watch)
  })
  scheduleTick(watch)
}

export function stopFolderRepoGitUpgradeWatch(): void {
  const watch = activeWatch
  if (!watch) {
    return
  }
  activeWatch = null
  watch.disposed = true
  watch.stop.abort()
  setFolderRepoGitUpgradeWakeListener(null)
  rejectedMarkers.clear()
  untrustedMarkers.clear()
  if (watch.timer) {
    clearTimeout(watch.timer)
    watch.timer = null
  }
  watch.unsubscribeVisibility()
}
