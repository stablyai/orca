import fs from 'node:fs'
import { isMainThread } from 'node:worker_threads'
import { enterSyncCall, exitSyncCall } from './main-sync-calls'

// Calls that resolve a path or touch a file: each can wait on the filesystem's own locks.
const ANNOTATED_FS_CALLS = [
  'accessSync',
  'appendFileSync',
  'copyFileSync',
  'existsSync',
  'fsyncSync',
  'lstatSync',
  'mkdirSync',
  'openSync',
  'readdirSync',
  'readFileSync',
  'realpathSync',
  'renameSync',
  'rmSync',
  'statSync',
  'unlinkSync',
  'writeFileSync'
] as const

let installed = false

/** One sync `node:fs` call, called with the receiver and arguments its caller passed. */
type SyncFsCall = (this: unknown, ...args: unknown[]) => unknown

function isSyncFsCall(value: unknown): value is SyncFsCall {
  return typeof value === 'function'
}

function pathLabel(target: unknown): string {
  return typeof target === 'string' ? target : typeof target === 'number' ? 'fd' : String(target)
}

/**
 * Main thread only: every sync fs call names itself to the stall probe and the hang watchdog, so a
 * beachball inside one (a disk stall) says which file and call held main.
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
    const source = `fs.${name}`
    const annotated: SyncFsCall = function (...args) {
      const label = pathLabel(args[0])
      const call = enterSyncCall(source, label)
      try {
        return original.apply(this, args)
      } finally {
        exitSyncCall(call, source, label)
      }
    }
    // realpathSync.native and similar statics stay reachable.
    Object.assign(annotated, original)
    Object.defineProperty(fs, name, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: annotated
    })
  }
}
