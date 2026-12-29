import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { resolveRealTargetPath, resolveSymlinkChain } from './project-order-file-io'

/**
 * Watches ~/.orca, the directory of every symlink hop (including dangling symlinks), the target file
 * itself (for deterministic in-place edits on macOS), and falls back to the nearest existing
 * ancestor directory when ~/.orca does not exist yet so later creation is seen.
 */
type WatchedDirectoryEntry = {
  ino: number
  dev: number
  watcher: FSWatcher
}

type DesiredDirectoryWatch = {
  ino: number
  dev: number
  names: Set<string>
}

export class ProjectOrderFileWatcher {
  private readonly dirWatchers = new Map<string, WatchedDirectoryEntry>()
  private readonly targetNamesByDir = new Map<string, Set<string>>()
  private fileWatcher: { path: string; ino: number; dev: number; watcher: FSWatcher } | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private readonly filePath: string,
    private readonly debounceMs: number,
    private readonly onExternalEvent: () => void
  ) {}

  get activeCount(): number {
    return this.dirWatchers.size + (this.fileWatcher ? 1 : 0)
  }

  async ensure(): Promise<void> {
    if (this.disposed) {
      return
    }
    const desired = new Map<string, DesiredDirectoryWatch>()
    const addTarget = (dir: string, info: { ino: number; dev: number }, name: string) => {
      const existing = desired.get(dir)
      if (existing) {
        existing.names.add(name)
      } else {
        desired.set(dir, { ino: info.ino, dev: info.dev, names: new Set([name]) })
      }
    }

    const addWatchForPath = async (targetPath: string) => {
      let currentDir = dirname(targetPath)
      let childName = basename(targetPath)
      for (;;) {
        try {
          const info = await stat(currentDir)
          if (info.isDirectory()) {
            addTarget(currentDir, info, childName)
            // Also watch the immediate parent so replacing currentDir (new inode) wakes ensure().
            const parentDir = dirname(currentDir)
            if (parentDir !== currentDir) {
              try {
                const parentInfo = await stat(parentDir)
                if (parentInfo.isDirectory()) {
                  addTarget(parentDir, parentInfo, basename(currentDir))
                }
              } catch {
                // Parent unavailable; continue with currentDir watch.
              }
            }
            return
          }
        } catch {
          // Climb one level to watch for directory creation (e.g. ~/.orca inside homePath).
        }
        const parent = dirname(currentDir)
        if (parent === currentDir) {
          return
        }
        childName = basename(currentDir)
        currentDir = parent
      }
    }

    const realPath = await resolveRealTargetPath(this.filePath)
    const hops = await resolveSymlinkChain(this.filePath)
    for (const path of new Set([...hops, realPath])) {
      await addWatchForPath(path)
    }

    if (this.disposed) {
      return
    }

    for (const [dir, entry] of this.dirWatchers.entries()) {
      const next = desired.get(dir)
      if (!next || entry.ino !== next.ino || entry.dev !== next.dev) {
        entry.watcher.close()
        this.dirWatchers.delete(dir)
        this.targetNamesByDir.delete(dir)
      }
    }

    for (const [dir, target] of desired.entries()) {
      this.targetNamesByDir.set(dir, target.names)
      if (this.dirWatchers.has(dir)) {
        continue
      }
      try {
        const watcher = watch(dir, { persistent: false }, (_eventType, filename) => {
          const watchedNames = this.targetNamesByDir.get(dir)
          if (filename && watchedNames && !watchedNames.has(filename.toString())) {
            return
          }
          this.schedule()
        })
        watcher.on('error', () => {
          watcher.close()
          this.dirWatchers.delete(dir)
          this.targetNamesByDir.delete(dir)
          this.schedule()
        })
        this.dirWatchers.set(dir, { ino: target.ino, dev: target.dev, watcher })
      } catch {
        // Directory disappeared between stat and watch; next ensure retries.
      }
    }

    await this.ensureDirectFileWatcher(realPath)
  }

  dispose(): void {
    this.disposed = true
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    this.closeDirectFileWatcher()
    for (const entry of this.dirWatchers.values()) {
      entry.watcher.close()
    }
    this.dirWatchers.clear()
    this.targetNamesByDir.clear()
  }

  private async ensureDirectFileWatcher(targetPath: string): Promise<void> {
    try {
      const info = await stat(targetPath)
      if (this.disposed) {
        return
      }
      if (!info.isFile()) {
        this.closeDirectFileWatcher()
        return
      }
      if (
        this.fileWatcher?.path === targetPath &&
        this.fileWatcher.ino === info.ino &&
        this.fileWatcher.dev === info.dev
      ) {
        return
      }
      this.closeDirectFileWatcher()
      const watcher = watch(targetPath, { persistent: false }, () => {
        this.schedule()
      })
      watcher.on('error', () => {
        this.closeDirectFileWatcher()
        this.schedule()
      })
      this.fileWatcher = { path: targetPath, ino: info.ino, dev: info.dev, watcher }
    } catch {
      this.closeDirectFileWatcher()
    }
  }

  private closeDirectFileWatcher(): void {
    if (this.fileWatcher) {
      this.fileWatcher.watcher.close()
      this.fileWatcher = null
    }
  }

  private schedule(): void {
    if (this.disposed) {
      return
    }
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.disposed) {
        this.onExternalEvent()
      }
    }, this.debounceMs)
  }
}
