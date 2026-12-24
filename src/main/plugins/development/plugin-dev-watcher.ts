import { realpathSync, statSync, type BigIntStats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { subscribeViaWatcherProcess } from '../../ipc/filesystem/watcher-process/parcel-watcher-process'
import { isWatcherSubscribeTimeoutFailure } from '../../ipc/filesystem/watcher-process/parcel-watcher-process-failure'
import type { WatcherProcessSubscribeOptions } from '../../ipc/filesystem/watcher-process/parcel-watcher-process-protocol'
import type { WatcherProcessSubscription } from '../../ipc/filesystem/watcher-process/parcel-watcher-process-subscription'
import { resolveWatcherRootPaths } from '../../ipc/filesystem/watcher-process/root-paths/watcher-event-root-path-rewrite'
import { watcherDirectoryIdentity } from '../../ipc/filesystem/watcher-process/root-paths/watcher-directory-identity'
import { PluginDevNestedWorktrees } from './plugin-dev-nested-worktrees'
import { bumpPluginDevRevision, recordPluginDevEdit } from './plugin-dev-revision'
import { isIgnoredPluginDevPath, pluginDevWatchIgnoreOptions } from './plugin-dev-watcher-ignore'

// Deleted roots can reject unsubscribe after the native stream has stopped.
function releaseSubscription(subscription: WatcherProcessSubscription): void {
  void subscription.unsubscribe().catch(() => undefined)
}

function addPluginRootParent(parentNames: Map<string, Set<string>>, root: string): void {
  const { watchRoot: parent } = resolveWatcherRootPaths(dirname(root))
  const names = parentNames.get(parent) ?? new Set<string>()
  names.add(basename(root))
  parentNames.set(parent, names)
}

type PluginRootBinding = { physicalRoot: string; identity: string | null }
type PluginDevWatcherRecovery = 'interruption' | 'overflow' | 'root'
type PluginDevWatcherError = (retry?: boolean, recovery?: PluginDevWatcherRecovery) => void

function pluginRootBinding(physicalRoot: string, entry: BigIntStats): PluginRootBinding | null {
  return entry.isDirectory() ? { physicalRoot, identity: watcherDirectoryIdentity(entry) } : null
}

function readPluginRootBindingSync(physicalRoot: string): PluginRootBinding | null {
  try {
    return pluginRootBinding(physicalRoot, statSync(physicalRoot, { bigint: true }))
  } catch {
    return null
  }
}

async function readPluginRootBinding(requestedRoot: string): Promise<PluginRootBinding | null> {
  try {
    const physicalRoot = await realpath(requestedRoot)
    return pluginRootBinding(physicalRoot, await stat(physicalRoot, { bigint: true }))
  } catch {
    return null
  }
}

export class PluginDevWatcher {
  private readonly subscriptions: WatcherProcessSubscription[] = []
  private readonly physicalRoots = new Map<string, string>()
  private readonly rootBindings = new Map<string, PluginRootBinding | null>()
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private generation = 0
  private timedOutForCurrentBinding = false

  constructor(private readonly subscribePath = subscribeViaWatcherProcess) {}

  start(
    devPaths: readonly string[],
    refresh: () => void,
    onWatcherError?: PluginDevWatcherError
  ): void {
    this.stopSubscriptions()
    this.timedOutForCurrentBinding = false
    const requestedRoots = new Set(devPaths.map((path) => resolve(path)))
    for (const path of this.physicalRoots.keys()) {
      if (!requestedRoots.has(path)) {
        this.physicalRoots.delete(path)
      }
    }
    const parentNames = new Map<string, Set<string>>()
    for (const requestedRoot of requestedRoots) {
      const { watchRoot } = resolveWatcherRootPaths(requestedRoot, {
        realpath: (candidate) => {
          const physicalRoot = realpathSync.native(candidate)
          this.physicalRoots.set(requestedRoot, physicalRoot)
          return physicalRoot
        }
      })
      this.rootBindings.set(requestedRoot, readPluginRootBindingSync(watchRoot))
      // macOS parent streams are recursive; Windows child edits also report parent names.
      if (process.platform !== 'darwin' && process.platform !== 'win32') {
        // A dangling symlink still needs its last physical parent watched.
        const physicalRoot = this.physicalRoots.get(requestedRoot) ?? watchRoot
        for (const root of new Set([requestedRoot, physicalRoot])) {
          addPluginRootParent(parentNames, root)
        }
      }
      this.subscribe(
        requestedRoot,
        {
          ...(process.platform === 'win32' ? { backend: 'windows' } : {}),
          ...pluginDevWatchIgnoreOptions()
        },
        false,
        refresh,
        onWatcherError
      )
    }
    for (const [parent, names] of parentNames) {
      this.subscribe(
        parent,
        { mode: 'shallow', include: [...names] },
        true,
        refresh,
        onWatcherError
      )
    }
  }

  dispose(): void {
    this.stopSubscriptions()
    this.physicalRoots.clear()
  }

  async checkRootBindings(): Promise<boolean | null> {
    const generation = this.generation
    const nextBindings = await Promise.all(
      [...this.rootBindings.keys()].map(async (root) => ({
        root,
        binding: await readPluginRootBinding(root)
      }))
    )
    if (generation !== this.generation) {
      return null
    }
    let changed = false
    for (const { root, binding } of nextBindings) {
      const previous = this.rootBindings.get(root)
      // Keep the last known binding when a present directory's metadata becomes ambiguous.
      if (
        previous &&
        binding &&
        previous.physicalRoot === binding.physicalRoot &&
        binding.identity === null
      ) {
        binding.identity = previous.identity
      }
      if (
        previous?.physicalRoot !== binding?.physicalRoot ||
        (binding?.identity && previous?.identity !== binding.identity)
      ) {
        changed = true
      }
      // Unknown identity stays quiet; a newly usable identity admits one conservative rebind.
      this.rootBindings.set(root, binding)
    }
    return changed
  }

  private stopSubscriptions(): void {
    this.generation += 1
    this.rootBindings.clear()
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
    for (const subscription of this.subscriptions.splice(0)) {
      releaseSubscription(subscription)
    }
  }

  private subscribe(
    path: string,
    options: WatcherProcessSubscribeOptions,
    parent: boolean,
    refresh: () => void,
    onWatcherError?: PluginDevWatcherError
  ): void {
    const generation = this.generation
    const retrySetupFailure = parent
      ? readPluginRootBindingSync(path) !== null
      : !!this.rootBindings.get(path)
    const worktrees = new PluginDevNestedWorktrees(path)
    let subscription: WatcherProcessSubscription | null = null
    let closed = false
    const isActive = (): boolean => generation === this.generation && !closed
    const requestRetry = (recovery?: PluginDevWatcherRecovery): void => {
      if (isActive() && (!this.timedOutForCurrentBinding || recovery === 'root')) {
        onWatcherError?.(true, recovery)
        this.scheduleRefresh(refresh)
      }
    }
    const fail = (recovery?: PluginDevWatcherRecovery, retry = true): void => {
      if (!isActive()) {
        return
      }
      if (!retry) {
        this.timedOutForCurrentBinding = true
        onWatcherError?.(false)
      } else {
        requestRetry(recovery)
      }
      closed = true
      if (subscription) {
        this.removeSubscription(subscription)
        releaseSubscription(subscription)
      }
    }
    if (!parent) {
      // Before the watch goes live, so a worktree removed right after is already known.
      void worktrees.scan()
    }
    void this.subscribePath(
      path,
      (error, events) => {
        if (!isActive()) {
          return
        }
        if (error) {
          fail(undefined, !isWatcherSubscribeTimeoutFailure(error))
        } else if (events.some((event) => event.type === 'delete' && event.path === path)) {
          fail('root')
        } else if (parent) {
          // Root replacement stops recursive watching without reporting an error.
          requestRetry('root')
        } else {
          // Why: a refresh remounts panels, so churn in folders that never ship must not cause one.
          const changes = events.filter((event) => !isIgnoredPluginDevPath(path, event.path))
          void worktrees.pluginEdits(changes).then((edits) => {
            if (isActive() && edits.size > 0) {
              // Open guests of this dev plugin remount on their next entry read.
              recordPluginDevEdit(path, edits.size)
              this.scheduleRefresh(refresh)
            }
          })
        }
      },
      options,
      {
        onInterruption: () => requestRetry('interruption'),
        onOverflow: () => requestRetry('overflow'),
        onTerminalError: (error) => fail(undefined, !isWatcherSubscribeTimeoutFailure(error))
      }
    )
      .then((created) => {
        subscription = created
        if (!isActive()) {
          releaseSubscription(created)
          return
        }
        this.subscriptions.push(created)
        // Catch edits between discovery and the native subscription becoming live.
        if (!parent) {
          bumpPluginDevRevision(path)
          this.scheduleRefresh(refresh)
          // Again: one added while the native watch was starting is not in the first scan.
          void worktrees.scan()
        }
      })
      .catch((error: unknown) => {
        if (isActive()) {
          closed = true
          // Missing roots recover through binding checks; crawl timeouts wait for a root change rather than looping.
          const timedOut = isWatcherSubscribeTimeoutFailure(error)
          if (timedOut) {
            this.timedOutForCurrentBinding = true
          }
          if (timedOut || !this.timedOutForCurrentBinding) {
            onWatcherError?.(timedOut ? false : retrySetupFailure)
          }
        }
      })
  }

  private removeSubscription(subscription: WatcherProcessSubscription): void {
    const index = this.subscriptions.indexOf(subscription)
    if (index !== -1) {
      this.subscriptions.splice(index, 1)
    }
  }

  private scheduleRefresh(refresh: () => void): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      refresh()
    }, 300)
  }
}
