import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readdir } from 'node:fs/promises'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import type { PluginDataArea } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { PluginKvStore } from './plugin-storage-store'

const DEBOUNCE_MS = 150
const AREA_BY_FILE: Readonly<Record<string, PluginDataArea>> = {
  'settings.json': 'settings',
  'storage.json': 'storage'
}

export type PluginDataFileChange = { pluginKey: string; area: PluginDataArea; keys: string[] }

type Snapshot = Map<string, string>

function readSnapshot(pluginsDataDir: string, pluginKey: string, file: string): Snapshot {
  const values = new PluginKvStore(
    pluginsDataDir,
    pluginKey,
    file as 'settings.json' | 'storage.json'
  ).getAll()
  return new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]))
}

function changedKeys(before: Snapshot, after: Snapshot): string[] {
  const keys = new Set([...before.keys(), ...after.keys()])
  return [...keys].filter((key) => before.get(key) !== after.get(key))
}

function parseWatchedPath(filename: string): { pluginKey: string; file: string } | null {
  const parts = filename.split(/[\\/]/)
  if (parts.length !== 2 || !AREA_BY_FILE[parts[1]] || !isQualifiedPluginKey(parts[0])) {
    return null
  }
  return { pluginKey: parts[0], file: parts[1] }
}

/**
 * Plugin settings/storage edited outside Quibo (by hand, another process, a restore) reach panels,
 * the worker and Settings only through change events, so the files are watched and diffed per key.
 */
export function watchPluginDataFiles(
  pluginsDataDir: string,
  onChange: (change: PluginDataFileChange) => void
): () => void {
  const snapshots = new Map<string, Snapshot>()
  const timers = new Map<string, NodeJS.Timeout>()
  let watcher: FSWatcher | null = null
  let disposed = false

  const flush = (pluginKey: string, file: string): void => {
    const id = `${pluginKey}/${file}`
    timers.delete(id)
    const next = readSnapshot(pluginsDataDir, pluginKey, file)
    const keys = changedKeys(snapshots.get(id) ?? new Map(), next)
    snapshots.set(id, next)
    if (keys.length > 0) {
      onChange({ pluginKey, area: AREA_BY_FILE[file], keys })
    }
  }

  const startWatching = (): void => {
    try {
      watcher = watch(
        pluginsDataDir,
        { recursive: true, persistent: false },
        (_event, filename) => {
          const target = filename ? parseWatchedPath(filename.toString()) : null
          if (!target) {
            return
          }
          const id = `${target.pluginKey}/${target.file}`
          clearTimeout(timers.get(id))
          timers.set(
            id,
            setTimeout(() => flush(target.pluginKey, target.file), DEBOUNCE_MS)
          )
        }
      )
      watcher.on('error', (error) => console.warn('[plugins] Plugin data watcher failed:', error))
    } catch (error) {
      console.warn('[plugins] Could not watch plugin data:', error)
    }
  }

  // Why: directory setup stays off the startup path; the watcher starts once baselines exist.
  void (async () => {
    try {
      await mkdir(pluginsDataDir, { recursive: true, mode: 0o700 })
      for (const pluginKey of await readdir(pluginsDataDir)) {
        if (isQualifiedPluginKey(pluginKey)) {
          for (const file of Object.keys(AREA_BY_FILE)) {
            snapshots.set(`${pluginKey}/${file}`, readSnapshot(pluginsDataDir, pluginKey, file))
          }
        }
      }
    } catch (error) {
      console.warn('[plugins] Could not read plugin data for change watching:', error)
    }
    if (!disposed) {
      startWatching()
    }
  })()

  return () => {
    disposed = true
    watcher?.close()
    for (const timer of timers.values()) {
      clearTimeout(timer)
    }
    timers.clear()
  }
}
