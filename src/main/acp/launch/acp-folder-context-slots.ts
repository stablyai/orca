import { realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'

const folderContextSlots = new Map<string, Promise<void>>()

/** The per-folder slot primitive acquireFolderContextSlotChain builds on: holds the slot for one
 *  folder-context file until the returned release runs. Exercised directly by tests. */
export async function acquireFolderContextSlot(cwd: string, path: string): Promise<() => void> {
  const target = join(await realpath(cwd).catch(() => resolve(cwd)), path)
  return slotForTarget(target)
}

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
 *  `cwd` would read it in: holds the slot for `path` in `cwd` and in every ancestor, acquired
 *  deepest first so concurrent chains cannot deadlock. Because every chain includes the
 *  filesystem root, two vibe opens never overlap at all; the open is short and abortable, so the
 *  serialization is deliberate. Release runs the releases in reverse. On `signal` abort the slots
 *  taken so far are released and the error is thrown. */
export async function acquireFolderContextSlotChain(
  cwd: string,
  path: string,
  signal?: AbortSignal
): Promise<() => void> {
  return acquireFolderContextSlotChainResolved(
    await realpath(cwd).catch(() => resolve(cwd)),
    path,
    signal
  )
}

/** Same, for a cwd already resolved with realpath: ancestors of a resolved path are canonical. */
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
