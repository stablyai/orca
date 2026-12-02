import { watch, type FSWatcher } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// Editors save in bursts; one pass covers them.
const SETTLE_MS = 300

/**
 * Watches the System default's settings.json: its folder, plus the folder of its target when it
 * is a link, since saving the target does not touch the link's folder. Before that folder exists,
 * its parent. Rebinds after each change, so a new folder or link target is picked up.
 */
export class ClaudeSettingsSourceWatch {
  private readonly watchers = new Map<string, { watcher: FSWatcher; names: Set<string> }>()
  private settle: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  constructor(
    private readonly home: () => string,
    private readonly changed: () => Promise<void>
  ) {}

  /** Rebinds when no watch is live, after a failure or before the folder existed. */
  ensure(): void {
    if (this.watchers.size === 0) {
      void this.bind()
    }
  }

  async bind(): Promise<void> {
    const home = this.home()
    const targets = new Map<string, Set<string>>()
    const add = (dir: string, name: string): void => {
      const names = targets.get(dir) ?? new Set<string>()
      // Lowercase: on a case-insensitive disk `Settings.json` is the same file.
      names.add(name.toLowerCase())
      targets.set(dir, names)
    }
    if ((await stat(home).catch(() => null))?.isDirectory()) {
      add(home, 'settings.json')
      const target = await realpath(join(home, 'settings.json')).catch(() => null)
      if (target && dirname(target) !== home) {
        add(dirname(target), basename(target))
      }
    } else {
      add(dirname(home), basename(home))
    }
    if (this.disposed) {
      return
    }
    for (const [dir, entry] of this.watchers) {
      if (!targets.has(dir)) {
        entry.watcher.close()
        this.watchers.delete(dir)
      }
    }
    for (const [dir, names] of targets) {
      const existing = this.watchers.get(dir)
      if (existing) {
        existing.names = names
      } else {
        this.open(dir, names)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.settle)
    for (const { watcher } of this.watchers.values()) {
      watcher.close()
    }
    this.watchers.clear()
  }

  private open(dir: string, names: Set<string>): void {
    try {
      const watcher = watch(dir, { persistent: false }, (_event, filename) => {
        const entry = this.watchers.get(dir)
        if (!filename || entry?.names.has(String(filename).toLowerCase())) {
          this.schedule()
        }
      })
      watcher.on('error', () => {
        watcher.close()
        if (this.watchers.get(dir)?.watcher === watcher) {
          this.watchers.delete(dir)
        }
      })
      this.watchers.set(dir, { watcher, names })
    } catch (error) {
      console.warn('[claude-profile] Could not watch Claude settings:', error)
    }
  }

  private schedule(): void {
    if (this.disposed) {
      return
    }
    clearTimeout(this.settle)
    this.settle = setTimeout(() => {
      this.settle = undefined
      void this.bind()
        .then(this.changed)
        .catch((error: unknown) => {
          console.warn('[claude-profile] Account settings sync failed:', error)
        })
    }, SETTLE_MS)
    this.settle.unref?.()
  }
}
