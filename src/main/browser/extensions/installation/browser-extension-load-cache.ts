import { resolve } from 'node:path'
import { getBrowserExtensionInstallStore } from './browser-extension-install-store'

export function createBrowserExtensionLoadCache<Source extends { path: string }, Prepared>(
  prepareUncached: (extension: Source) => Promise<Prepared>
): {
  prepareBrowserExtensionDirectory: (
    extension: Source,
    options?: { refresh?: boolean }
  ) => Promise<Prepared>
  forgetPreparedBrowserExtensionDirectory: (path: string) => void
} {
  const pending = new Map<string, Promise<Prepared>>()
  const preparedThisRun = new Map<string, Prepared>()

  function keepPrepared(key: string, result: Prepared): void {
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

  async function prepareBrowserExtensionDirectory(
    extension: Source,
    options: { refresh?: boolean } = {}
  ): Promise<Prepared> {
    const key = resolve(extension.path)
    let running = pending.get(key)
    const prepared = preparedThisRun.get(key)
    if (prepared && !options.refresh && !running) {
      return prepared
    }
    if (!running) {
      running = prepareUncached(extension)
      pending.set(key, running)
    }
    try {
      const result = await running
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

  function forgetPreparedBrowserExtensionDirectory(path: string): void {
    const key = resolve(path)
    preparedThisRun.delete(key)
    pending.delete(key)
  }

  return { prepareBrowserExtensionDirectory, forgetPreparedBrowserExtensionDirectory }
}
