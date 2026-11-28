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

/** Serializes a folder-context file across the whole chain of folders an agent walking up from
 *  `realCwd` would read it in: holds the slot for `path` in `realCwd` and in every ancestor,
 *  acquired deepest first so concurrent chains cannot deadlock. The chain must reach the
 *  filesystem root — the agent reads AGENTS.md from any ancestor up to it, so the root slot is
 *  what keeps two opens in unrelated folders from overlapping; that global serialization is
 *  deliberate, and each open is bounded by ACP_SESSION_OPEN_TIMEOUT_MS, so a hung open delays
 *  others by at most that bound. `realCwd` must already be realpath-resolved: ancestors of a
 *  resolved path are canonical. Release runs the releases in reverse. On `signal` abort the
 *  slots taken so far are released and the error is thrown. */
export async function acquireFolderContextSlotChainResolved(
  realCwd: string,
  path: string,
  signal?: AbortSignal
): Promise<() => void> {
  const releases: (() => void)[] = []
  const releaseAll = (): void => {
    for (const release of releases.toReversed()) {
      release()
    }
  }
  let dir = realCwd
  for (;;) {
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
    const parent = dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  return releaseAll
}
