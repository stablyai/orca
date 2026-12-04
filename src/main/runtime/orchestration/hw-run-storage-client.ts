import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import type {
  HwRunStorageArgs,
  HwRunStorageOperation,
  HwRunStoragePaths,
  HwRunStorageRequest,
  HwRunStorageResponse,
  HwRunStorageValue
} from './hw-run-storage-protocol'

export function createHwRunStorage({ policyPath, journalPath }: HwRunStoragePaths) {
  const filename = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'hw-run-storage-worker-entry.js'
  )
  const queue = new WorkerThreadRequestQueue<HwRunStorageRequest, HwRunStorageResponse>({
    factory: () =>
      spawnWorkerThread(filename, {
        name: 'orca-hw-run-storage',
        workerData: { policyPath, journalPath }
      }),
    idleTeardownMs: 60_000,
    maxConsecutiveDeaths: 2,
    queueCap: { maxQueuedCalls: 32, describeFull: () => 'HW-run storage queue is full.' },
    awaitRetirement: true,
    createUnavailableError: (message) => new Error(`HW-run storage unavailable: ${message}`),
    describeTimeout: (ms) => `HW-run storage timed out after ${ms}ms`,
    describeExit: (code) => `HW-run storage worker exited with code ${code}`,
    describeCrashLoop: (error) => `HW-run storage worker crashed repeatedly: ${error}`,
    onUnavailable: (error) => console.error('[hw-run] storage worker unavailable', error)
  })

  async function call<K extends HwRunStorageOperation>(
    op: K,
    ...args: HwRunStorageArgs<K>
  ): Promise<HwRunStorageValue<K>> {
    const reply = await queue.dispatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: op and args share K, which the union cannot correlate.
      (id) => ({ id, op, args }) as HwRunStorageRequest,
      10_000
    )
    if (!reply.ok) {
      throw new Error(reply.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matched worker reply contains this operation's result.
    return reply.value as HwRunStorageValue<K>
  }

  return {
    open: () => call('open'),
    projectState: (...args: HwRunStorageArgs<'projectState'>) => call('projectState', ...args),
    claim: (...args: HwRunStorageArgs<'claim'>) => call('claim', ...args),
    bind: (...args: HwRunStorageArgs<'bind'>) => call('bind', ...args),
    ownedJob: (...args: HwRunStorageArgs<'ownedJob'>) => call('ownedJob', ...args),
    recipientKey: (...args: HwRunStorageArgs<'recipientKey'>) => call('recipientKey', ...args),
    bindRecipient: (...args: HwRunStorageArgs<'bindRecipient'>) => call('bindRecipient', ...args),
    async close() {
      queue.dispose()
      await queue.retired()
    }
  }
}
