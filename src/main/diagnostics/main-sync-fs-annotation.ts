import fs from 'node:fs'
import { isMainThread } from 'node:worker_threads'
import { enterSyncCall, exitSyncCall, SYNC_CALL_FD_LABEL } from './main-sync-calls'

// Calls that resolve a path or touch a file or descriptor: each can wait on the filesystem's own locks.
const ANNOTATED_FS_CALLS = [
  'accessSync',
  'appendFileSync',
  'chmodSync',
  'closeSync',
  'copyFileSync',
  'cpSync',
  'existsSync',
  'fstatSync',
  'fsyncSync',
  'ftruncateSync',
  'linkSync',
  'lstatSync',
  'mkdirSync',
  'mkdtempSync',
  'opendirSync',
  'openSync',
  'readdirSync',
  'readFileSync',
  'readlinkSync',
  'readSync',
  'readvSync',
  'realpathSync',
  'renameSync',
  'rmdirSync',
  'rmSync',
  'statSync',
  'symlinkSync',
  'truncateSync',
  'unlinkSync',
  'utimesSync',
  'writeFileSync',
  'writeSync',
  'writevSync'
] as const

let installed = false

/** One sync `node:fs` call, called with the receiver and arguments its caller passed. */
type SyncFsCall = (this: unknown, ...args: unknown[]) => unknown

function isSyncFsCall(value: unknown): value is SyncFsCall {
  return typeof value === 'function'
}

// typeof only: converting or inspecting an arbitrary argument could throw where the real call would not.
function pathLabel(target: unknown): string {
  return typeof target === 'string'
    ? target
    : typeof target === 'number'
      ? SYNC_CALL_FD_LABEL
      : 'path'
}

function annotate(source: string, original: SyncFsCall): SyncFsCall {
  return function (...args) {
    const label = pathLabel(args[0])
    const call = enterSyncCall(source, label)
    try {
      return original.apply(this, args)
    } finally {
      exitSyncCall(call, source, label)
    }
  }
}

/** The fs module itself, or a wrapper that carries a static such as `native`. */
type AnnotationOwner = typeof fs | SyncFsCall

function replace(target: AnnotationOwner, name: string, value: unknown): void {
  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: true,
    writable: true,
    value
  })
}

/**
 * Main thread only: the sync fs calls above name themselves to the stall probe and the hang
 * watchdog, so a beachball inside one (a disk stall) says which file and call held main. Code that
 * kept its own reference to an fs function before this runs is not covered.
 */
export function annotateMainThreadSyncFs(): void {
  if (!isMainThread || installed) {
    return
  }
  installed = true
  for (const name of ANNOTATED_FS_CALLS) {
    const original: unknown = Object.getOwnPropertyDescriptor(fs, name)?.value
    if (!isSyncFsCall(original)) {
      continue
    }
    const annotated = annotate(`fs.${name}`, original)
    // Statics such as realpathSync.native stay reachable, and are annotated too.
    Object.assign(annotated, original)
    const native: unknown = Object.getOwnPropertyDescriptor(original, 'native')?.value
    if (isSyncFsCall(native)) {
      replace(annotated, 'native', annotate(`fs.${name}.native`, native))
    }
    replace(fs, name, annotated)
  }
}
