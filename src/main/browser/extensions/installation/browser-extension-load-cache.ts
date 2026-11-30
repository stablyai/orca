import { resolve } from 'node:path'
import { getBrowserExtensionInstallStore } from './browser-extension-install-store'
import {
  prepareBrowserExtensionDirectoryUncached,
  type BrowserExtensionLoadSource,
  type PreparedBrowserExtensionDirectory
} from './browser-extension-load-directory'

const pending = new Map<string, Promise<PreparedBrowserExtensionDirectory>>()
const preparedThisRun = new Map<string, PreparedBrowserExtensionDirectory>()

/**
 * A folder is prepared once per run (an Orca update, which brings a new shim, is a new run), so a
 * profile reopening later, or a second profile, reuses it. An unpacked copy is never rewritten
 * under a profile running it; `refresh` (Settings › Reload) prepares it again.
 */
export async function prepareBrowserExtensionDirectory(
  extension: BrowserExtensionLoadSource,
  options: { refresh?: boolean } = {}
): Promise<PreparedBrowserExtensionDirectory> {
  const key = resolve(extension.path)
  let running = pending.get(key)
  const prepared = preparedThisRun.get(key)
  // Why not while a preparation runs: a profile starting mid-Reload must load the finished copy.
  if (prepared && !options.refresh && !running) {
    return prepared
  }
  if (!running) {
    running = prepareBrowserExtensionDirectoryUncached(extension)
    pending.set(key, running)
  }
  try {
    const result = await running
    // Forgotten meanwhile (its folder was replaced): this result describes the old contents.
    if (pending.get(key) === running) {
      keepPrepared(key, result)
    }
    return result
  } finally {
    if (pending.get(key) === running) {
      pending.delete(key)
    }
  }
}

/** Folders are kept only while installed, so failed installs, updates and removals never pile up. */
function keepPrepared(key: string, result: PreparedBrowserExtensionDirectory): void {
  const installed = new Set(
    getBrowserExtensionInstallStore()
      .list()
      .map((extension) => resolve(extension.path))
  )
  for (const path of preparedThisRun.keys()) {
    if (!installed.has(path)) {
      preparedThisRun.delete(path)
    }
  }
  if (installed.has(key)) {
    preparedThisRun.set(key, result)
  }
}

/** A store version folder is about to be replaced on disk: prepare it afresh next time. */
export function forgetPreparedBrowserExtensionDirectory(path: string): void {
  const key = resolve(path)
  preparedThisRun.delete(key)
  pending.delete(key)
}
