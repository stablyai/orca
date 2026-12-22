import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import type { WatcherProcessEvent } from '../../ipc/filesystem/watcher-process/parcel-watcher-process-protocol'
import { declaredPluginPaths } from '../artifacts/plugin-artifact-validation'
import { MAX_PLUGIN_FILES } from '../artifacts/plugin-content-hash'
import { holdsManifestFile, isNestedWorktree } from '../artifacts/plugin-nested-worktree'
import { isIgnoredPluginDevPath, pluginDevPathSegments } from './plugin-dev-watcher-ignore'

// A worktree added or removed at once reports thousands of paths in one batch.
const EVENTS_PER_TURN = 1_000

/** `lost`: a worktree whose `.git` is gone, so its deletions are git removing it. */
type FolderState = 'worktree' | 'lost' | 'plugin'

const manifestPathsByRoot = new Map<string, ReadonlySet<string>>()

/** Records the files a dev manifest names, so the watcher keeps the worktrees the tree hash keeps. */
export function recordPluginDevManifest(
  root: string,
  manifest: PluginManifest
): ReadonlySet<string> {
  const paths = declaredPluginPaths(manifest)
  manifestPathsByRoot.set(resolve(root), paths)
  return paths
}

/** Tells changes to a dev plugin from changes inside linked worktrees in its folder. */
export class PluginDevNestedWorktrees {
  // Why remembered: a removed worktree loses its `.git` before its other files are reported.
  private readonly known = new Set<string>()
  private scanned = Promise.resolve()

  constructor(private readonly root: string) {}

  /** Learns the worktrees already there, so removing one that never changed is not an edit either. */
  scan(): Promise<void> {
    this.scanned = this.scanned.then(() => this.learnWorktrees())
    return this.scanned
  }

  private async learnWorktrees(): Promise<void> {
    const folders = [this.root]
    let entries = 0
    for (const folder of folders) {
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        const path = join(folder, entry.name)
        if (isIgnoredPluginDevPath(this.root, path)) {
          continue
        }
        if (entry.isDirectory() && (await isNestedWorktree(this.subfolder(path)))) {
          this.known.add(path)
          continue
        }
        // Counted as the tree hash counts, so any tree it accepts is scanned to the end.
        entries += 1
        if (entries > MAX_PLUGIN_FILES) {
          return
        }
        if (entry.isDirectory()) {
          folders.push(path)
        }
      }
    }
  }

  /** The changed paths outside nested worktrees. */
  async pluginEdits(events: readonly WatcherProcessEvent[]): Promise<Set<string>> {
    await this.scanned
    const checked = new Map<string, FolderState>()
    const edits = new Set<string>()
    for (const [index, event] of events.entries()) {
      if (index > 0 && index % EVENTS_PER_TURN === 0) {
        await yieldToEventLoop()
      }
      if (!(await this.isInsideWorktree(event, checked))) {
        edits.add(event.path)
      }
    }
    return edits
  }

  private async isInsideWorktree(
    event: WatcherProcessEvent,
    checked: Map<string, FolderState>
  ): Promise<boolean> {
    let dir = this.root
    for (const segment of pluginDevPathSegments(this.root, event.path)) {
      dir = join(dir, segment)
      let state = checked.get(dir)
      if (state === undefined) {
        state = await this.folderState(dir)
        checked.set(dir, state)
      }
      if (state === 'worktree') {
        return true
      }
      if (state === 'lost') {
        if (event.type === 'delete') {
          return true
        }
        this.known.delete(dir)
        checked.set(dir, 'plugin')
      }
    }
    return false
  }

  private async folderState(dir: string): Promise<FolderState> {
    const folder = this.subfolder(dir)
    if (await isNestedWorktree(folder)) {
      this.known.add(dir)
      return 'worktree'
    }
    return this.known.has(dir) && !holdsManifestFile(folder) ? 'lost' : 'plugin'
  }

  private subfolder(dir: string) {
    return { root: this.root, dir, manifestPaths: manifestPathsByRoot.get(this.root) ?? new Set() }
  }
}
