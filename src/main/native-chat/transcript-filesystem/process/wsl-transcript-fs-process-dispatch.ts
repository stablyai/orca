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
  resolveWslTranscriptFsAotTarget,
  type WslTranscriptFsLaunch,
  resolveWslTranscriptFsProcessEntryPath
} from './wsl-transcript-fs-process-spawn'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { wslTranscriptFsProcessFailureError } from '../wsl-transcript-fs-error'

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

type Lane = { client: WslTranscriptFsProcessClient; launch: WslTranscriptFsLaunch }
const clientsByLane = new Map<string, Lane>()
let nodeEntry: Promise<string> | undefined

function resolveNodeEntry(): Promise<string> {
  nodeEntry ??= resolveWslTranscriptFsProcessEntryPath().catch((error: unknown) => {
    nodeEntry = undefined
    throw wslTranscriptFsProcessFailureError(error)
  })
  return nodeEntry
}

async function getLaneClient(
  laneKey: string,
  signal: AbortSignal
): Promise<WslTranscriptFsProcessClient> {
  signal.throwIfAborted()
  const launch =
    resolveWslTranscriptFsAotTarget() ??
    (await waitForPromiseWithSignal(resolveNodeEntry(), signal))
  const existing = clientsByLane.get(laneKey)
  if (existing) {
    // The installed runtime can change between spawns while a lane still owns file handles.
    existing.launch = launch
    return existing.client
  }
  const lane: Lane = {
    launch,
    client: new WslTranscriptFsProcessClient(() => forkWslTranscriptFsProcess(lane.launch))
  }
  clientsByLane.set(laneKey, lane)
  return lane.client
}

export async function runWslTranscriptFsProcess<T>(
  request: WslTranscriptFsReusableProcessCall,
  signal: AbortSignal,
  laneKey: string
): Promise<T> {
  if (inVitestWorker()) {
    return runInProcess<T>(request)
  }
  const client = await getLaneClient(laneKey, signal)
  return client.run<T>(request, signal)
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
  const client = await getLaneClient(laneKey, signal)
  return client.open(path, signal, regularFile)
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
