import { Worker } from 'node:worker_threads'
import { afterEach, expect, it } from 'vitest'
import {
  spawnNativeProcess,
  spawnNativeProcessSync,
  execNativeFileSync
} from '@orca/process-host/native-process-spawn'
import { setSyncSpawnBoundary } from '@orca/process-host/spawn-observer'
import {
  describeSyncCall,
  recordSyncCallsOnThisThread,
  resetSyncCallsForTests,
  longestSyncCall,
  enterSyncCall,
  exitSyncCall
} from '../diagnostics/main-sync-calls'
import { createWorkerThreadChildProcessTestEntry } from './worker-thread-child-process-worker.test-fixtures'
import { WorkerThreadChildProcessHost } from './worker-thread-child-process'

afterEach(() => {
  setSyncSpawnBoundary()
  resetSyncCallsForTests()
})

it('loads the bundled child worker and answers a configured shell request', async () => {
  const entry = await createWorkerThreadChildProcessTestEntry()
  const worker = new Worker(entry.entryPath)
  try {
    const host = new WorkerThreadChildProcessHost(() => worker)
    expect(await host.discover({ kind: 'shell', shell: 'cmd.exe' })).toEqual({
      kind: 'shell',
      shell: 'cmd.exe',
      gitBashPath: null,
      fallback: null
    })
  } finally {
    await worker.terminate()
    await entry.dispose()
  }
})

it.each([
  ['spawn', spawnNativeProcess],
  ['spawnSync', spawnNativeProcessSync],
  ['execFileSync', execNativeFileSync]
] as const)('records only the basename when %s throws', (method, launch) => {
  recordSyncCallsOnThisThread(true)
  setSyncSpawnBoundary({ enter: enterSyncCall, exit: exitSyncCall })
  expect(() => launch('C:\\private\\tools\\probe.exe', ['private\0argument'], {})).toThrow()
  const call = longestSyncCall()
  expect(call && describeSyncCall(call.source, call.label, 100)).toBe(
    `child_process.${method}: probe.exe`
  )
})
