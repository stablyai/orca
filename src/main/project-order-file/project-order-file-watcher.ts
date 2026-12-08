import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import { resolveRealTargetPath } from './project-order-file-io'

/** Watches ~/.orca and any symlink target directory so atomic renames and dotfiles syncs trigger refresh. */
export class ProjectOrderFileWatcher {
  private readonly watchers = new Map<string, FSWatcher>()
  private readonly targetNamesByDir = new Map<string, Set<string>>()
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private readonly filePath: string,
    private readonly debounceMs: number,
    private readonly onExternalEvent: () => void
  ) {}

  get activeCount(): number {
    return this.watchers.size
  }

  async ensure(): Promise<void> {
    if (this.disposed) {
      return
    }
    const desired = new Map<string, Set<string>>()
    const addTarget = (targetPath: string) => {
      const dir = dirname(targetPath)
      const name = basename(targetPath)
      const existing = desired.get(dir)
      if (existing) {
        existing.add(name)
      } else {
        desired.set(dir, new Set([name]))
      }
    }
    addTarget(this.filePath)
    const realPath = await resolveRealTargetPath(this.filePath)
    if (realPath !== this.filePath) {
      addTarget(realPath)
    }

    for (const [dir, watcher] of this.watchers.entries()) {
      if (!desired.has(dir)) {
        watcher.close()
        this.watchers.delete(dir)
        this.targetNamesByDir.delete(dir)
      }
    }

    for (const [dir, names] of desired.entries()) {
      this.targetNamesByDir.set(dir, names)
      if (this.watchers.has(dir)) {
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
          this.watchers.delete(dir)
          this.targetNamesByDir.delete(dir)
        })
        this.watchers.set(dir, watcher)
      } catch {
        // Directory does not exist yet (e.g. ~/.orca not created); will attach on next read/write.
      }
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    for (const watcher of this.watchers.values()) {
      watcher.close()
    }
    this.watchers.clear()
    this.targetNamesByDir.clear()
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
