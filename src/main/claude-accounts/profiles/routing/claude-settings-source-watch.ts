import { watch, type FSWatcher } from 'node:fs'
import { readFile, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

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
  /** The file's content at the last pass, so saves that change no value start none. */
  private lastText: string | null | undefined
  private awaited: Promise<boolean> | undefined

  constructor(
    private readonly home: () => string,
    /** Resolves false when a pass did not finish, so the same text is synced again next save. */
    private readonly changed: () => Promise<boolean>
  ) {}

  /** Rebinds when no watch is live, after a failure or before the folder existed. */
  ensure(): void {
    if (this.watchers.size === 0) {
      void this.bind()
    }
  }

  /** Records the text the caller is about to sync, so an unchanged save is skipped later. */
  async noteSynced(): Promise<void> {
    this.lastText = await this.readText()
  }

  /** Forgets the recorded text after a pass that did not finish, so the same save retries. */
  forgetSynced(): void {
    this.lastText = undefined
  }

  /** Parsed and reserialized, so a formatting-only save matches; unparsable text as is. */
  private async readText(): Promise<string | null> {
    const text = await readFile(join(this.home(), 'settings.json'), 'utf8').catch(() => null)
    try {
      return text === null ? null : JSON.stringify(JSON.parse(text))
    } catch {
      return text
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
      const file = join(home, 'settings.json')
      add(home, 'settings.json')
      // A link's target, even one in the same folder or not created yet.
      const link = await readlink(file).catch(() => null)
      if (link !== null) {
        const target = (await realpath(file).catch(() => null)) ?? resolve(home, link)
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
        // Rebind, and sync in case the error hid a save.
        this.schedule()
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
        .then(async () => {
          const text = await this.readText()
          if (text === this.lastText) {
            return
          }
          this.lastText = text
          const pass = this.changed()
          // A save during a pending pass joins it; one continuation per pass, not per save.
          if (pass === this.awaited) {
            return
          }
          this.awaited = pass
          const ok = await pass
          if (this.awaited === pass) {
            this.awaited = undefined
          }
          if (!ok) {
            this.lastText = undefined
          }
        })
        .catch((error: unknown) => {
          console.warn('[claude-profile] Account settings sync failed:', error)
        })
    }, SETTLE_MS)
    this.settle.unref?.()
  }
}
