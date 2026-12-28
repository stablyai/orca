import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { KiroUsageStore } from '../usage/kiro/store'
import {
  scanKiroUsageFilesViaWorker,
  stopUsageScanWorker
} from '../usage/scan-worker/usage-scan-worker-spawn'
import { createUsageService } from './usage-service'

vi.mock('../worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: () => worker
}))

const worker = Object.assign(new EventEmitter(), {
  postMessage() {},
  terminate: async () => {
    throw new Error('termination failed')
  }
})

it.each([true, false])(
  'checks for Kiro exit after termination fails (exit during flush: %s)',
  async (exits) => {
    const service = createUsageService({
      signal: new AbortController().signal,
      userDataPath: '.',
      readCatalog: async () => ({ repoIds: [], worktreesByRepo: [] }),
      claudeProfileDirs: async () => [],
      openCodeAccountDataDirs: async () => [],
      telemetry: { isEnabled: async () => false, capture: async () => false }
    })
    const scan = scanKiroUsageFilesViaWorker([], {
      path: 'kiro.json',
      schemaVersion: 1,
      worktreeFingerprint: '[]'
    })
    const cancelled = scan.catch((error: unknown) => error)
    const flush = vi.spyOn(KiroUsageStore.prototype, 'flush')
    try {
      if (exits) {
        flush.mockImplementationOnce(async () => {
          worker.emit('exit', 1)
        })
        await expect(service.stop()).resolves.toBeUndefined()
      } else {
        await expect(service.stop()).rejects.toThrow('termination failed')
      }
      expect(await cancelled).toEqual(new Error('Usage scan scheduler disposed'))
    } finally {
      flush.mockRestore()
      worker.emit('exit', 1)
      await stopUsageScanWorker()
    }
  }
)
