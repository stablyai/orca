import { watch, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { resolveRealTargetPath } from './project-order-file-io'

/**
 * Watches ~/.orca, any symlink target directory (including dangling symlinks), the target file
 * itself (for deterministic in-place edits on macOS), and falls back to the nearest existing
 * ancestor directory when ~/.orca does not exist yet so later creation is seen.
 */
export class ProjectOrderFileWatcher {
  private readonly dirWatchers = new Map<string, FSWatcher>()
  private readonly targetNamesByDir = new Map<string, Set<string>>()
  private fileWatcher: { path: string; ino: number; watcher: FSWatcher } | null = null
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
    const desired = new Map<string, Set<string>>()
    const addTarget = (dir: string, name: string) => {
      const existing = desired.get(dir)
      if (existing) {
        existing.add(name)
      } else {
        desired.set(dir, new Set([name]))
      }
    }

    const addWatchForPath = async (targetPath: string) => {
      let currentDir = dirname(targetPath)
      let childName = basename(targetPath)
      for (let depth = 0; depth < 3; depth += 1) {
        try {
          const info = await stat(currentDir)
          if (info.isDirectory()) {
            addTarget(currentDir, childName)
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

    await addWatchForPath(this.filePath)
    const realPath = await resolveRealTargetPath(this.filePath)
    if (realPath !== this.filePath) {
      await addWatchForPath(realPath)
    }

    for (const [dir, watcher] of this.dirWatchers.entries()) {
      if (!desired.has(dir)) {
        watcher.close()
        this.dirWatchers.delete(dir)
        this.targetNamesByDir.delete(dir)
      }
    }

    for (const [dir, names] of desired.entries()) {
      this.targetNamesByDir.set(dir, names)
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
        this.dirWatchers.set(dir, watcher)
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
    for (const watcher of this.dirWatchers.values()) {
      watcher.close()
    }
    this.dirWatchers.clear()
    this.targetNamesByDir.clear()
  }

  private async ensureDirectFileWatcher(targetPath: string): Promise<void> {
    try {
      const info = await stat(targetPath)
      if (!info.isFile()) {
        this.closeDirectFileWatcher()
        return
      }
      if (this.fileWatcher?.path === targetPath && this.fileWatcher.ino === info.ino) {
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
      this.fileWatcher = { path: targetPath, ino: info.ino, watcher }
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
