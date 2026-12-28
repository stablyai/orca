import { LazyWorkerThreadHost } from '../../../worker-threads/lazy-worker-thread-host'
import * as paths from '../../../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type { BrowserExtensionManifestSummary } from './browser-extension-manifest'

export type ManifestRequest = { id: number; directory: string }
export type ManifestResponse =
  | { id: number; summary: BrowserExtensionManifestSummary }
  | { id: number; raw: BrowserExtensionManifestSummary }
  | { id: number; name: string }
  | { id: number; error: string }

type ManifestRead = PromiseWithResolvers<BrowserExtensionManifestSummary> & {
  raw?: BrowserExtensionManifestSummary
}

// A stalled folder must not consume the capacity for installs or the periodic update check.
const readers = {
  unpacked: createManifestReader(),
  webstore: createManifestReader(),
  update: createManifestReader()
}

export function readBrowserExtensionManifestViaWorker(
  directory: string,
  source: keyof typeof readers = 'unpacked'
): Promise<BrowserExtensionManifestSummary> {
  return readers[source](directory)
}

function createManifestReader() {
  let nextId = 1
  const pending = new Map<number, ManifestRead>()
  // A timed-out filesystem call still occupies a slot until it replies or the worker retires.
  const expired = new Set<number>()
  const workerName = 'orca-browser-extension-manifest'
  const host = new LazyWorkerThreadHost<ManifestResponse>({
    name: workerName,
    factory: () =>
      spawnWorkerThread(
        paths.resolveWorkerThreadEntryPath(
          paths.currentWorkerEntryLayout(__dirname),
          'browser-extension-manifest-worker-entry.js'
        ),
        { name: workerName }
      ),
    idleTeardownMs: 10_000,
    isIdle: () => pending.size === 0,
    onMessage: (response) => {
      const call = pending.get(response.id)
      if ('raw' in response) {
        if (call) {
          call.raw = response.raw
        }
        return
      }
      expired.delete(response.id)
      if (!call) {
        return
      }
      if ('summary' in response) {
        call.resolve(response.summary)
      } else if ('name' in response && call.raw) {
        call.resolve({ ...call.raw, name: response.name })
      } else {
        call.reject(new Error('error' in response ? response.error : 'Missing extension manifest'))
      }
    },
    onUnavailable: (error) =>
      console.warn('[browser] extension manifest worker unavailable:', error),
    onError: rejectPending,
    onExit: (code) => rejectPending(new Error(`Extension manifest worker exited with code ${code}`))
  })

  function rejectPending(error: Error): void {
    host.destroy()
    expired.clear()
    for (const call of pending.values()) {
      call.reject(error)
    }
  }

  return async (directory: string): Promise<BrowserExtensionManifestSummary> => {
    if (pending.size + expired.size >= 16) {
      throw new Error('Too many concurrent extension manifest reads')
    }
    const worker = host.ensure()
    if (!worker) {
      throw new Error(host.warnUnavailable(pending.size + 1))
    }
    const id = nextId++
    const call: ManifestRead = Promise.withResolvers<BrowserExtensionManifestSummary>()
    pending.set(id, call)
    const timeout = setTimeout(() => {
      expired.add(id)
      call.reject(new Error('Reading extension manifest timed out'))
    }, 30_000)
    timeout.unref()
    try {
      worker.postMessage({ id, directory } satisfies ManifestRequest)
      return await call.promise
    } catch (error) {
      // Localization is optional. Keep the required fields even if the worker stalls or exits.
      if (call.raw) {
        return call.raw
      }
      throw error
    } finally {
      clearTimeout(timeout)
      pending.delete(id)
      if (!pending.size && expired.size) {
        host.destroy()
        expired.clear()
      } else if (!pending.size) {
        host.scheduleIdleTeardown()
      }
    }
  }
}
