import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { open, type FileHandle } from 'node:fs/promises'
import {
  invalidTranscriptHandleError,
  type WslTranscriptFsReusableProcessCall
} from './wsl-transcript-fs-process-protocol'
import { decodeWslTranscriptFsProcessValue } from './wsl-transcript-fs-process-decode'
import { WslTranscriptFsProcessClient } from './wsl-transcript-fs-process-client'
import type { WslTranscriptFsProcessHandle } from './wsl-transcript-fs-process-slot'
import { wslTranscriptFsHandleOwners } from './wsl-transcript-fs-process-handle-owner'
import { openPinnedRegularFile } from './pinned-regular-file'
import { WslTranscriptFsProcessOperations } from './wsl-transcript-fs-process-operations'
import {
  forkWslTranscriptFsProcess,
  prepareWslTranscriptFsProcess
} from './wsl-transcript-fs-process-spawn'

// Require the worker global too: leaked VITEST=true must never enable in-process UNC I/O in real apps.
function inVitestWorker(): boolean {
  return process.env.VITEST === 'true' && '__vitest_worker__' in globalThis
}

// Tests reuse child dispatch/decoding in-process; production always crosses the process boundary.
let inProcessOperations: WslTranscriptFsProcessOperations | null = null

function runInProcess<T>(request: WslTranscriptFsReusableProcessCall): Promise<T> {
  inProcessOperations ??= new WslTranscriptFsProcessOperations()
  return inProcessOperations
    .execute({ ...request, id: 0 })
    .then((value) => decodeWslTranscriptFsProcessValue(request.operation, value)) as Promise<T>
}

const clientsByLane = new Map<string, WslTranscriptFsProcessClient>()

async function getLaneClient(
  laneKey: string,
  signal: AbortSignal,
  preferNode = false
): Promise<WslTranscriptFsProcessClient> {
  signal.throwIfAborted()
  const ready = prepareWslTranscriptFsProcess()
  if (ready) {
    await waitForPromiseWithSignal(ready, signal)
  }
  const existing = clientsByLane.get(laneKey)
  if (existing) {
    return existing
  }
  const client = new WslTranscriptFsProcessClient(() => forkWslTranscriptFsProcess(preferNode))
  clientsByLane.set(laneKey, client)
  return client
}

export async function runWslTranscriptFsProcess<T>(
  request: WslTranscriptFsReusableProcessCall,
  signal: AbortSignal,
  laneKey: string
): Promise<T> {
  if (inVitestWorker()) {
    return runInProcess<T>(request)
  }
  return (await getLaneClient(laneKey, signal, request.operation === 'drive-root')).run<T>(
    request,
    signal
  )
}

export async function openWslTranscriptFsProcess(
  path: string,
  signal: AbortSignal,
  laneKey: string,
  regularFile = false
): Promise<WslTranscriptFsProcessHandle | FileHandle> {
  if (inVitestWorker()) {
    // Test suites use real FileHandles and the native ownership path.
    return regularFile ? openPinnedRegularFile(path) : open(path, 'r')
  }
  return (await getLaneClient(laneKey, signal)).open(path, signal, regularFile)
}

export function readWslTranscriptFsProcess(
  handle: WslTranscriptFsProcessHandle,
  position: number,
  length: number,
  signal: AbortSignal
): Promise<Buffer> {
  const owner = wslTranscriptFsHandleOwners.get(handle)
  return owner
    ? owner.read(handle, position, length, signal)
    : Promise.reject(invalidTranscriptHandleError())
}

export function closeWslTranscriptFsProcess(handle: WslTranscriptFsProcessHandle): Promise<void> {
  return wslTranscriptFsHandleOwners.get(handle)?.close(handle) ?? Promise.resolve()
}

export function isWslTranscriptFsProcessHandle(
  value: FileHandle | WslTranscriptFsProcessHandle
): value is WslTranscriptFsProcessHandle {
  return 'wslTranscriptFsProcessHandle' in value
}
