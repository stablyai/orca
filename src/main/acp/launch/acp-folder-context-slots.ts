import { dirname, join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'

const folderContextSlots = new Map<string, Promise<void>>()

/** Holds the slot for one folder-context file until the returned release runs. */
async function slotForTarget(target: string): Promise<() => void> {
  const previous = folderContextSlots.get(target) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => gate)
  folderContextSlots.set(target, tail)
  await previous
  return () => {
    release()
    if (folderContextSlots.get(target) === tail) {
      folderContextSlots.delete(target)
    }
  }
}

const depthOf = (dir: string): number => dir.split(/[\\/]/).filter(Boolean).length

// Byte-wise, not localeCompare: that returns 0 for canonically equivalent but distinct strings
// (NFC vs NFD), which would leave same-depth slots ordered by insertion order and allow ABBA.
const comparePaths = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** The folders whose `path` file an agent may read at open, deepest first: `realCwd`'s
 *  ancestors up to the filesystem root plus any `extraDirs` (e.g. a resolved $VIBE_HOME),
 *  deduped. Deepest-first with a total-order tie-break is a global lock order, so concurrent
 *  chains cannot deadlock. */
export function folderChainDirs(realCwd: string, extraDirs: readonly string[] = []): string[] {
  const dirs = new Set<string>(extraDirs)
  for (let dir = realCwd; ; dir = dirname(dir)) {
    dirs.add(dir)
    if (dirname(dir) === dir) {
      break
    }
  }
  return [...dirs].sort((a, b) => depthOf(b) - depthOf(a) || comparePaths(a, b))
}

/** Serializes a folder-context file across every folder in `folderChainDirs`: holds the slot
 *  for `path` in each, acquired deepest first so concurrent chains cannot deadlock. The chain
 *  must reach the filesystem root — the agent reads AGENTS.md from any ancestor up to it, so
 *  the root slot is what keeps two opens in unrelated folders from overlapping; that global
 *  serialization is deliberate, and each open is bounded by ACP_SESSION_OPEN_TIMEOUT_MS, so a
 *  hung open delays others by at most that bound. `realCwd` and `extraDirs` must already be
 *  realpath-resolved: ancestors of a resolved path are canonical. Release runs the releases
 *  in reverse. On `signal` abort the slots taken so far are released and the error is thrown. */
export async function acquireFolderContextSlotChainResolved(
  realCwd: string,
  path: string,
  signal?: AbortSignal,
  extraDirs: readonly string[] = []
): Promise<() => void> {
  const releases: (() => void)[] = []
  const releaseAll = (): void => {
    for (const release of releases.toReversed()) {
      release()
    }
  }
  for (const dir of folderChainDirs(realCwd, extraDirs)) {
    if (signal?.aborted) {
      releaseAll()
      throwIfSignalAborted(signal)
    }
    const slot = slotForTarget(join(dir, path))
    try {
      releases.push(await waitForPromiseWithSignal(slot, signal))
    } catch (error) {
      // The abandoned slot may still resolve once its holder releases; release it then, or
      // its gate never settles and the map entry would wedge every later acquire.
      void slot.then(
        (release) => release(),
        () => undefined
      )
      releaseAll()
      throw error
    }
  }
  return releaseAll
}
