import { unrefTimer } from '#shared/timers/unref-timer'
import { LazyWorkerThreadHost } from '../../../worker-threads/lazy-worker-thread-host'
import * as paths from '../../../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type { BrowserExtensionManifestSummary } from './browser-extension-manifest'

type CommandLabels = { locale: string; descriptions: string[] }
export type ManifestRequest = { id: number; directory: string; commands?: CommandLabels }
type ReadResult = BrowserExtensionManifestSummary | string[]
export type ManifestResponse =
  | { id: number; result: ReadResult }
  | { id: number; raw: BrowserExtensionManifestSummary }
  | { id: number; name: string }
  | { id: number; error: string }

type ManifestRead = PromiseWithResolvers<ReadResult> & {
  raw?: BrowserExtensionManifestSummary
}

// Give each operation its own admission limit and worker lifetime.
const readers = {
  unpacked: createManifestReader(),
  reload: createManifestReader(),
  webstore: createManifestReader(),
  update: createManifestReader()
}

const commandReader = createManifestReader()

export async function localizeCommandDescriptions(
  directory: string,
  locale: string,
  descriptions: string[]
): Promise<string[]> {
  const result = await commandReader(directory, { locale, descriptions }).catch(() => descriptions)
  return Array.isArray(result) ? result : descriptions
}

export async function readBrowserExtensionManifestViaWorker(
  directory: string,
  source: keyof typeof readers = 'unpacked'
): Promise<BrowserExtensionManifestSummary> {
  const result = await readers[source](directory)
  if (Array.isArray(result)) {
    throw new Error('Missing extension manifest')
  }
  return result
}

function createManifestReader() {
  let nextId = 1
  let retirement: Promise<void> | undefined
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
    awaitRetirement: true,
    strictRetirement: true,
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
      if ('result' in response) {
        call.resolve(response.result)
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

  return async (directory: string, commands?: CommandLabels): Promise<ReadResult> => {
    if (pending.size + expired.size >= 16) {
      throw new Error('Too many concurrent extension manifest reads')
    }
    const id = nextId++
    const call: ManifestRead = Promise.withResolvers<ReadResult>()
    pending.set(id, call)
    let timeout: NodeJS.Timeout | undefined
    try {
      if (host.isRetiring) {
        retirement ??= new Promise<void>((resume) =>
          host.waitForRetirement(resume, resume)
        ).finally(() => {
          retirement = undefined
        })
        await retirement
      }
      const worker = host.ensure()
      if (!worker) {
        throw new Error(host.warnUnavailable(pending.size))
      }
      timeout = setTimeout(() => {
        expired.add(id)
        call.reject(new Error('Reading extension manifest timed out'))
      }, 30_000)
      unrefTimer(timeout)
      worker.postMessage({ id, directory, commands } satisfies ManifestRequest)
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
